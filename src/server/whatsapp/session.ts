import type { AuthenticationState, BaileysEventMap, WAMessageKey, WASocket, WAVersion } from "baileys";
import type { Logger } from "pino";
import { AppError, isAppError } from "@/server/errors";
import type {
  ConnectionReason,
  ConnectionSnapshot,
  LinkRequest,
  SendMessageResponse,
  ServerEvent,
} from "@/shared/contract";
import type { AuthHandle, AuthStore } from "./auth-store";
import { backoffDelay, classifyClose, closeCode } from "./close-policy";
import { separateAuthors } from "./event-order";
import type { MessageStore } from "./message-store";

export type WhatsAppSocket = Pick<
  WASocket,
  | "ev"
  | "ws"
  | "user"
  | "sendMessage"
  | "requestPairingCode"
  | "logout"
  | "end"
  | "onWhatsApp"
  | "groupFetchAllParticipating"
> & { signalRepository: { lidMapping: Pick<WASocket["signalRepository"]["lidMapping"], "getPNsForLIDs"> } };

export interface SessionDeps {
  auth: AuthStore;
  store: MessageStore;
  createSocket(auth: AuthenticationState, version: WAVersion | undefined): WhatsAppSocket;
  /** Versão atual do WhatsApp Web, ou undefined para usar a embutida no Baileys. */
  fetchVersion(): Promise<WAVersion | undefined>;
  emit(event: ServerEvent): void;
  logger: Logger;
  random?: () => number;
}

export const LINK_TIMEOUT_MS = 180_000;
export const SEND_TIMEOUT_MS = 30_000;
/** Consulta local de vínculos entre LID e número; travada, não pode segurar as mensagens. */
export const LOOKUP_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 20_000;
const LOGOUT_TIMEOUT_MS = 10_000;
/** Uma conexão que durou isto zera a espera crescente. */
const STABLE_CONNECTION_MS = 60_000;
const MAX_QUEUED_SENDS = 20;
const VERSION_REFUSED = 405;
const QR_REFS_ENDED = 408;

const INITIAL: ConnectionSnapshot = {
  status: "idle",
  linked: false,
  qr: null,
  pairingCode: null,
  linkExpiresAt: null,
  retryAt: null,
  user: null,
  reason: null,
};

interface LinkAttempt {
  request: LinkRequest;
  timer: ReturnType<typeof setTimeout>;
  codeRequested: boolean;
  shown: boolean;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError("timeout")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Só o nome do erro: mensagens do Baileys podem citar números e conteúdo. */
const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** Endereços da chave que ainda dependem de consulta: o par LID e número já vem em alguns eventos. */
const keyJids = (key: WAMessageKey) => [
  key.remoteJidAlt ? null : key.remoteJid,
  key.participantAlt ? null : key.participant,
];

/** Dono do único socket do Baileys no processo e do ciclo de vida da conexão. */
export class WhatsAppSession {
  readonly #deps: SessionDeps;
  #snapshot = INITIAL;
  #socket: WhatsAppSocket | null = null;
  /** Muda a cada conexão ou desligamento; invalida trabalho assíncrono anterior. */
  #epoch = 0;
  #link: LinkAttempt | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #restarted = false;
  #openedAt: number | null = null;
  #version: WAVersion | undefined;
  #operations: Promise<unknown> = Promise.resolve();
  #sends: Promise<unknown> = Promise.resolve();
  #queuedSends = 0;
  /** Eventos do Baileys à espera de consulta de LID, aplicados na ordem de chegada. */
  #events: Promise<unknown> = Promise.resolve();
  #pendingEvents = 0;
  /** Muda quando as conversas são apagadas; eventos anteriores deixam de valer. */
  #storeGeneration = 0;

  constructor(deps: SessionDeps) {
    this.#deps = deps;
  }

  get snapshot(): ConnectionSnapshot {
    return this.#snapshot;
  }

  /** Reconecta se houver uma sessão vinculada guardada. */
  start(): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#socket || this.#snapshot.status !== "idle") return;
      try {
        if (!(await this.#deps.auth.open()).linked) return;
      } catch (error) {
        this.#storageFailed(error);
        return;
      }
      this.#update({ status: "connecting", linked: true });
      void this.#connect();
    });
  }

  link(request: LinkRequest): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#snapshot.linked) throw new AppError("already_linked");
      this.#disconnect();
      // Restos de um pareamento não concluído fariam o próximo login ser recusado.
      await this.#clearSession();
      this.#attempt = 0;
      this.#restarted = false;
      this.#link = {
        request,
        timer: setTimeout(() => void this.#failLink("link_expired"), LINK_TIMEOUT_MS),
        codeRequested: false,
        shown: false,
      };
      this.#set({ ...INITIAL, status: "connecting", linkExpiresAt: Date.now() + LINK_TIMEOUT_MS });
      void this.#connect();
    });
  }

  cancelLink(): Promise<void> {
    return this.#exclusive(async () => {
      if (!this.#link) return;
      this.#disconnect();
      this.#set(INITIAL);
      await this.#clearSession();
    });
  }

  reconnect(): Promise<void> {
    return this.#exclusive(async () => {
      if (!this.#snapshot.linked) throw new AppError("no_session");
      if (this.#snapshot.status === "connected" || this.#snapshot.status === "connecting") return;
      this.#disconnect();
      this.#attempt = 0;
      this.#restarted = false;
      this.#update({ status: "connecting", reason: null, retryAt: null });
      void this.#connect();
    });
  }

  logout(): Promise<{ remoteLogout: boolean }> {
    return this.#exclusive(async () => {
      const socket = this.#snapshot.status === "connected" ? this.#socket : null;
      // Solto antes do pedido: o 401 que ele provoca não deve parecer um logout pelo celular.
      if (socket) this.#socket = null;
      this.#disconnect();
      let remoteLogout = false;
      if (socket) {
        try {
          await withTimeout(socket.logout(), LOGOUT_TIMEOUT_MS);
          remoteLogout = true;
        } catch (error) {
          this.#deps.logger.warn({ error: errorName(error) }, "whatsapp.logout_not_confirmed");
        }
        this.#end(socket);
      }
      this.#set(INITIAL);
      await this.#clearSession();
      return { remoteLogout };
    });
  }

  /** Envios em série; cada um tem prazo próprio, para um travado não segurar os demais. */
  async sendText(requestedChat: string, text: string): Promise<SendMessageResponse> {
    this.#requireSocket();
    const { store, logger } = this.#deps;
    if (!store.resolveChat(requestedChat)) throw new AppError("chat_not_found");
    if (this.#queuedSends >= MAX_QUEUED_SENDS) throw new AppError("busy");
    this.#queuedSends += 1;
    const task = this.#sends.then(async () => {
      const socket = this.#requireSocket();
      const chatId = store.resolveChat(requestedChat);
      if (!chatId) throw new AppError("chat_not_found");
      try {
        const sent = await withTimeout(socket.sendMessage(chatId, { text }), SEND_TIMEOUT_MS);
        if (!sent?.key.id) throw new AppError("send_failed");
        store.upsertMessages([sent]);
        const message = store.getMessage(chatId, sent.key.id);
        if (!message) throw new AppError("send_failed");
        return { chatId: store.resolveChat(chatId) ?? chatId, message };
      } catch (error) {
        logger.warn({ error: errorName(error) }, "whatsapp.send_failed");
        throw isAppError(error) ? error : new AppError("send_failed");
      }
    });
    this.#sends = task.catch(() => {});
    return task.finally(() => {
      this.#queuedSends -= 1;
    });
  }

  /** Abre a conversa de um número, depois de confirmar que ele usa WhatsApp. */
  async startChat(phone: string): Promise<string> {
    const socket = this.#requireSocket();
    const { store, logger } = this.#deps;
    let found: Awaited<ReturnType<WhatsAppSocket["onWhatsApp"]>>;
    try {
      found = await withTimeout(socket.onWhatsApp(phone), QUERY_TIMEOUT_MS);
    } catch (error) {
      logger.warn({ error: errorName(error) }, "whatsapp.number_check_failed");
      throw isAppError(error) ? error : new AppError("send_failed");
    }
    const jid = found?.find((entry) => entry.exists)?.jid;
    if (!jid) throw new AppError("number_not_found");
    store.learnMapping(jid, `${phone}@s.whatsapp.net`);
    return store.ensureChat(jid);
  }

  #requireSocket(): WhatsAppSocket {
    if (this.#snapshot.status !== "connected" || !this.#socket) throw new AppError("not_connected");
    return this.#socket;
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const task = this.#operations.then(work);
    this.#operations = task.catch(() => {});
    return task;
  }

  async #connect(): Promise<void> {
    const epoch = ++this.#epoch;
    const { auth, createSocket, fetchVersion, logger } = this.#deps;
    let handle: AuthHandle;
    try {
      handle = await auth.open();
    } catch (error) {
      if (epoch === this.#epoch) this.#storageFailed(error);
      return;
    }
    this.#version ??= await fetchVersion().catch(() => undefined);
    if (epoch !== this.#epoch) return;
    try {
      const socket = createSocket(handle.state, this.#version);
      this.#socket = socket;
      this.#listen(socket, handle);
    } catch (error) {
      logger.error({ error: errorName(error) }, "whatsapp.socket_failed");
      this.#scheduleRetry();
    }
  }

  #listen(socket: WhatsAppSocket, handle: AuthHandle): void {
    const { store, logger } = this.#deps;
    const flushEvents = separateAuthors(socket.ev);
    if (socket.user) store.identify(socket.user.id, socket.user.lid);
    const on = <T extends keyof BaileysEventMap>(event: T, listener: (arg: BaileysEventMap[T]) => void) =>
      socket.ev.on(event, (arg) => {
        if (this.#socket === socket) listener(arg);
      });

    on("creds.update", () => {
      this.#noteLinked(handle);
      handle.save().catch((error) => logger.error({ error: errorName(error) }, "whatsapp.credentials_not_saved"));
    });
    on("connection.update", (update) => {
      this.#noteLinked(handle);
      if (update.qr) this.#onQr(socket, update.qr);
      if (update.connection === "open") this.#onOpen(socket);
      if (update.connection === "close") {
        // O WhatsApp já considera entregue o que está no buffer, e o Baileys o descarta ao encerrar.
        this.#attemptWork(flushEvents);
        this.#onClose(closeCode(update.lastDisconnect?.error));
      }
    });
    const apply = (jids: (string | null | undefined)[], work: () => void) => this.#applyEvent(socket, jids, work);
    on("messaging-history.set", (batch) =>
      apply(
        [
          ...batch.chats.map(({ id }) => id),
          ...batch.contacts.map(({ id }) => id),
          ...batch.messages.flatMap(({ key }) => keyJids(key)),
        ],
        () => store.applyHistory(batch),
      ),
    );
    // "append" traz as recebidas com o aplicativo desligado e as próprias; o histórico tem evento separado.
    on("messages.upsert", ({ messages }) =>
      apply(messages.flatMap(({ key }) => keyJids(key)), () => store.upsertMessages(messages)),
    );
    on("messages.update", (updates) =>
      apply(updates.flatMap(({ key }) => keyJids(key)), () => store.updateMessages(updates)),
    );
    on("message-receipt.update", (updates) =>
      apply(updates.map(({ key }) => key.remoteJid), () => store.applyReceipts(updates)),
    );
    on("messages.delete", (target) =>
      "keys" in target
        ? apply(target.keys.map(({ remoteJid }) => remoteJid), () => store.deleteMessages(target.keys))
        : apply([target.jid], () => store.removeChats([target.jid])),
    );
    on("chats.delete", (jids) => apply(jids, () => store.removeChats(jids)));
    on("chats.update", (updates) => {
      // Zero ou null: a conversa foi lida em outro aparelho.
      const read = updates.flatMap(({ id, unreadCount }) => (id && (unreadCount === 0 || unreadCount === null) ? [id] : []));
      if (read.length) apply(read, () => read.forEach((id) => store.markRead(id)));
    });
    for (const event of ["contacts.upsert", "contacts.update"] as const)
      on(event, (contacts) =>
        apply(contacts.map(({ id, phoneNumber }) => (phoneNumber ? null : id)), () => store.upsertContacts(contacts)),
      );
    for (const event of ["groups.upsert", "groups.update"] as const)
      on(event, (groups) => apply([], () => store.applyGroups(groups)));
    on("group-participants.update", (update) => apply([], () => store.updateParticipants(update)));
    on("lid-mapping.update", ({ lid, pn }) => apply([], () => store.learnMapping(lid, pn)));
    // O Baileys só emite evento para acks com erro; o ack simples é a prova de que o servidor aceitou.
    socket.ws.on("CB:ack,class:message", ({ attrs }: { attrs: Record<string, string | undefined> }) => {
      const { id, from, error } = attrs;
      if (this.#socket === socket && id && from && !error) apply([from], () => store.setStatus(from, id, "sent"));
    });
  }

  /**
   * Aplica um evento às conversas depois de descobrir o número dos LIDs novos. O Baileys guarda
   * esses vínculos, mas nem sempre os anuncia. Sem consulta nem fila, aplica na hora.
   */
  #applyEvent(socket: WhatsAppSocket, jids: (string | null | undefined)[], work: () => void): void {
    const { store } = this.#deps;
    const generation = this.#storeGeneration;
    if (this.#pendingEvents === 0 && store.unknownLids(jids).length === 0) {
      this.#attemptWork(work);
      return;
    }
    this.#pendingEvents += 1;
    this.#events = this.#events
      .then(async () => {
        if (generation !== this.#storeGeneration) return;
        const lids = store.unknownLids(jids);
        const mappings = lids.length ? await this.#lookUpLids(socket, lids) : [];
        if (generation !== this.#storeGeneration) return;
        // Vínculos de um socket substituído não valem, mas a mensagem que ele entregou não volta.
        if (this.#socket === socket) for (const { lid, pn } of mappings) store.learnMapping(lid, pn);
        work();
      })
      .catch((error) => this.#eventFailed(error))
      .finally(() => {
        this.#pendingEvents -= 1;
      });
  }

  /** Uma falha ao aplicar um evento não pode interromper os demais ouvintes nem a reconexão. */
  #attemptWork(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#eventFailed(error);
    }
  }

  #eventFailed(error: unknown): void {
    this.#deps.logger.error({ error: errorName(error) }, "whatsapp.event_failed");
  }

  async #lookUpLids(socket: WhatsAppSocket, lids: string[]) {
    try {
      return (await withTimeout(socket.signalRepository.lidMapping.getPNsForLIDs(lids), LOOKUP_TIMEOUT_MS)) ?? [];
    } catch (error) {
      this.#deps.logger.warn({ error: errorName(error) }, "whatsapp.lid_lookup_failed");
      return [];
    }
  }

  /** O celular confirmou: a sessão vale e o prazo do vínculo deixa de contar. */
  #noteLinked(handle: AuthHandle): void {
    if (!handle.linked || this.#snapshot.linked) return;
    this.#stopLink();
    this.#set({ ...INITIAL, status: "connecting", linked: true });
  }

  #onQr(socket: WhatsAppSocket, qr: string): void {
    const link = this.#link;
    if (!link) return;
    if (link.request.method === "qr") {
      link.shown = true;
      this.#update({ status: "waiting_qr", qr });
      return;
    }
    // O primeiro QR indica que o socket já aceita o pedido de código.
    if (link.codeRequested) return;
    link.codeRequested = true;
    withTimeout(socket.requestPairingCode(link.request.phone), QUERY_TIMEOUT_MS).then(
      (pairingCode) => {
        if (this.#link !== link || this.#socket !== socket) return;
        link.shown = true;
        this.#update({ status: "waiting_code", pairingCode });
      },
      (error) => {
        this.#deps.logger.warn({ error: errorName(error) }, "whatsapp.pairing_code_failed");
        if (this.#link === link && this.#socket === socket) void this.#failLink("pairing_code_failed");
      },
    );
  }

  #onOpen(socket: WhatsAppSocket): void {
    const { store, logger } = this.#deps;
    this.#stopLink();
    this.#restarted = false;
    this.#openedAt = Date.now();
    const id = socket.user?.id;
    if (id) store.identify(id, socket.user?.lid);
    const phone = id?.split(/[:@]/)[0];
    this.#set({
      ...INITIAL,
      status: "connected",
      linked: true,
      user: { name: socket.user?.name ?? null, phone: phone ? `+${phone}` : null },
    });
    logger.info("whatsapp.connected");
    withTimeout(socket.groupFetchAllParticipating(), QUERY_TIMEOUT_MS).then(
      (groups) => {
        if (this.#socket === socket) this.#applyEvent(socket, [], () => store.applyGroups(Object.values(groups)));
      },
      (error) => logger.warn({ error: errorName(error) }, "whatsapp.groups_unavailable"),
    );
  }

  #onClose(code: number | undefined): void {
    const { linked } = this.#snapshot;
    const link = this.#link;
    const action = classifyClose(code);
    this.#deps.logger.info({ code: code ?? null, action, linked }, "whatsapp.closed");
    if (this.#openedAt !== null && Date.now() - this.#openedAt >= STABLE_CONNECTION_MS) this.#attempt = 0;
    this.#dropSocket();
    // Uma recusa de versão se resolve consultando a atual de novo.
    if (code === VERSION_REFUSED) this.#version = undefined;

    if (action === "restart" && !this.#restarted) {
      this.#restarted = true;
      this.#update({ status: "connecting", qr: null });
      void this.#connect();
      return;
    }
    if (!linked) {
      if (link?.shown && code === QR_REFS_ENDED) void this.#failLink("link_expired");
      // Um código de pareamento não sobrevive à queda do socket que o pediu.
      else if (action === "retry" && link?.request.method === "qr") this.#scheduleRetry();
      else void this.#failLink("link_failed");
      return;
    }
    if (action === "logged_out") {
      this.#set({ ...INITIAL, status: "logged_out" });
      void this.#clearSession().catch(() => {});
    } else if (action === "replaced") this.#update({ status: "replaced", retryAt: null });
    else if (action === "forbidden") this.#update({ status: "error", reason: "forbidden", retryAt: null });
    else this.#scheduleRetry();
  }

  #scheduleRetry(): void {
    const delay = backoffDelay(this.#attempt, this.#deps.random);
    this.#attempt += 1;
    this.#update({ status: this.#link ? "connecting" : "reconnecting", qr: null, retryAt: Date.now() + delay });
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#connect();
    }, delay);
  }

  async #failLink(reason: ConnectionReason): Promise<void> {
    this.#disconnect();
    this.#set({ ...INITIAL, status: "error", reason });
    await this.#clearSession().catch(() => {});
  }

  /** Apaga credenciais e conversas; se o disco falhar, a interface precisa saber. */
  async #clearSession(): Promise<void> {
    this.#storeGeneration += 1;
    this.#deps.store.clear();
    try {
      await this.#deps.auth.clear();
    } catch (error) {
      this.#storageFailed(error);
      throw new AppError("internal");
    }
  }

  #storageFailed(error: unknown): void {
    this.#deps.logger.error({ error: errorName(error) }, "whatsapp.session_storage_failed");
    this.#disconnect();
    // `linked` permanece verdadeiro para oferecer "tentar de novo" e "desconectar".
    this.#set({ ...INITIAL, status: "error", linked: true, reason: "storage_failed" });
  }

  #disconnect(): void {
    this.#stopLink();
    this.#dropSocket();
  }

  #stopLink(): void {
    if (this.#link) clearTimeout(this.#link.timer);
    this.#link = null;
  }

  #dropSocket(): void {
    this.#epoch += 1;
    this.#openedAt = null;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    const socket = this.#socket;
    this.#socket = null;
    if (socket) this.#end(socket);
  }

  #end(socket: WhatsAppSocket): void {
    Promise.resolve(socket.end(undefined)).catch((error) =>
      this.#deps.logger.warn({ error: errorName(error) }, "whatsapp.socket_end_failed"),
    );
  }

  #update(patch: Partial<ConnectionSnapshot>): void {
    this.#set({ ...this.#snapshot, ...patch });
  }

  #set(snapshot: ConnectionSnapshot): void {
    this.#snapshot = snapshot;
    this.#deps.emit({ type: "connection", connection: snapshot });
  }
}
