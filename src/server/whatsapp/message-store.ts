import {
  type Chat,
  type Contact,
  type GroupMetadata,
  type GroupParticipant,
  isHostedLidUser,
  isHostedPnUser,
  isJidGroup,
  isLidUser,
  isPnUser,
  jidDecode,
  jidNormalizedUser,
  type LIDMapping,
  type MessageUserReceiptUpdate,
  type ParticipantAction,
  type proto,
  type WAMessage,
  type WAMessageKey,
  WAMessageStubType,
  type WAMessageUpdate,
} from "baileys";
import { type ChatDTO, LIMITS, type MessageDTO, type MessageStatus, type ServerEvent } from "@/shared/contract";
import { describeMessage } from "./message-content";
import { cleanName, isTruncated } from "./text";

export interface HistoryBatch {
  chats: Chat[];
  contacts: Contact[];
  messages: WAMessage[];
  lidPnMappings?: LIDMapping[];
}

interface StoredMessage {
  id: string;
  fromMe: boolean;
  senderJid: string | null;
  text: string;
  placeholder: boolean;
  edited: boolean;
  timestamp: number;
  status: MessageStatus | null;
  /** Chegou sem conteúdo legível (indecifrada ou agendada); uma versão posterior pode completá-la. */
  undecrypted: boolean;
  /** Somada ao contador da conversa e ainda não lida. */
  unread: boolean;
  /** Quem pediu a exclusão antes de sabermos os administradores do grupo. */
  revokeRequests?: Set<string>;
  /** Conteúdo original das próprias mensagens, para o reenvio pedido pelo Baileys. */
  raw: proto.IMessage | undefined;
}

interface StoredChat {
  id: string;
  messages: Map<string, StoredMessage>;
  unread: number;
  /** Número de ordem da última mensagem recebida; ver `ChatDTO.received`. */
  received: number;
  lastActivity: number;
}

interface ContactNames {
  /** Salvo pelo usuário na agenda, ou assunto do grupo. */
  name?: string;
  /** Escolhido pelo próprio remetente: não prova quem ele é. */
  notify?: string;
}

const NOTIFY_DELAY_MS = 100;
const MAX_IDENTITIES = 20_000;
const MAX_EARLY_STATUSES = 500;
const MAX_REVOKE_REQUESTS = 20;
const WHATSAPP_SERVICE = "0@s.whatsapp.net";

const STATUS_BY_CODE: readonly MessageStatus[] = ["error", "pending", "sent", "delivered", "read", "read"];
const STATUS_RANK: Record<MessageStatus, number> = { pending: 0, error: 1, sent: 2, delivered: 3, read: 4 };

const isLid = (jid: string) => Boolean(isLidUser(jid) || isHostedLidUser(jid));
const isPn = (jid: string) => Boolean(isPnUser(jid) || isHostedPnUser(jid));
const isGroup = (jid: string) => Boolean(isJidGroup(jid));

function toMillis(seconds: WAMessage["messageTimestamp"]): number {
  const value = Number(seconds ?? 0);
  return Number.isFinite(value) && value > 0 ? value * 1000 : 0;
}

function furthest(current: MessageStatus | null, next: MessageStatus): MessageStatus {
  return current === null || STATUS_RANK[next] > STATUS_RANK[current] ? next : current;
}

/** Sem conteúdo legível ainda: indecifrada, ou agendada cujo texto o Baileys revela depois com a mesma chave. */
const isUnreadable = (message: proto.IMessage | null | undefined) => !message || Boolean(message.conditionalRevealMessage);

/** Grava como a chave mais recente e descarta a mais antiga acima do limite. */
function setBounded<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value as string);
}

/**
 * Conversas e mensagens em memória, com limites. A mesma pessoa pode chegar por LID ou por
 * número: o número é o endereço canônico sempre que o vínculo entre os dois é conhecido.
 */
export class MessageStore {
  readonly #chats = new Map<string, StoredChat>();
  readonly #names = new Map<string, ContactNames>();
  readonly #pnByLid = new Map<string, string>();
  readonly #earlyStatuses = new Map<string, MessageStatus>();
  /** Mensagens recebidas que outro aparelho leu antes de chegarem aqui. */
  readonly #earlyReads = new Map<string, true>();
  readonly #admins = new Map<string, Set<string>>();
  readonly #self = new Set<string>();
  readonly #emit: (event: ServerEvent) => void;
  readonly #limits: { chats: number; messagesPerChat: number };
  #notifyTimer: ReturnType<typeof setTimeout> | null = null;
  #refreshNeeded = false;
  /** Nunca volta atrás, para uma conversa apagada e recriada não repetir um valor. */
  #receivedCount = 0;

  constructor(
    emit: (event: ServerEvent) => void,
    limits: { chats: number; messagesPerChat: number } = LIMITS,
  ) {
    this.#emit = emit;
    this.#limits = limits;
  }

  /** Endereços da própria conta, por número e LID. */
  identify(id: string, lid: string | undefined): void {
    for (const jid of [id, lid]) if (jid) this.#self.add(jidNormalizedUser(jid));
    if (lid) this.learnMapping(lid, id);
  }

  /** LIDs cujo número ainda não conhecemos. */
  unknownLids(jids: Iterable<string | null | undefined>): string[] {
    const lids = new Set<string>();
    for (const jid of jids) {
      const lid = jidNormalizedUser(jid ?? undefined);
      if (isLid(lid) && !this.#pnByLid.has(lid)) lids.add(lid);
    }
    return [...lids];
  }

  applyHistory(batch: HistoryBatch): void {
    for (const { lid, pn } of batch.lidPnMappings ?? []) this.learnMapping(lid, pn);
    this.#saveContacts(batch.contacts, false);
    for (const chat of batch.chats) {
      const jid = this.#canonical(chat.id);
      if (!jid) continue;
      const stored = this.#chat(jid);
      stored.unread = Math.max(stored.unread, chat.unreadCount ?? 0, 0);
      this.#touch(stored, toMillis(chat.conversationTimestamp));
    }
    // O histórico vem do mais novo para o mais antigo; invertido, empates de segundo ficam na ordem certa.
    for (const message of batch.messages.toReversed()) this.#insert(message);
    this.#notify(true);
  }

  /** Mensagens ao vivo ou recebidas enquanto o aplicativo estava desligado; o histórico não passa aqui. */
  upsertMessages(messages: WAMessage[]): void {
    for (const message of messages) {
      const result = this.#insert(message);
      if (!result) continue;
      if (result.isNew && !result.stored.fromMe && !this.#alreadyRead(message, result.chat.id)) {
        result.stored.unread = true;
        result.chat.unread += 1;
        result.chat.received = ++this.#receivedCount;
      }
      this.#publish(result.chat, result.stored);
    }
  }

  updateMessages(updates: WAMessageUpdate[]): void {
    for (const { key, update } of updates) {
      const jid = this.#chatJid(key);
      if (!jid || !key.id) continue;
      if (typeof update.status === "number") {
        const status = STATUS_BY_CODE[update.status];
        if (status && key.fromMe) this.setStatus(jid, key.id, status);
        else if (status === "read") this.#readElsewhere(jid, key.id);
      }
      const chat = this.#chats.get(jid);
      const stored = chat?.messages.get(key.id);
      if (!chat || !stored) continue;

      if (update.message === null && update.messageStubType === WAMessageStubType.REVOKE) {
        if (!this.#mayRevoke(chat, stored, key)) continue;
        this.#revoke(stored);
      } else if (update.message) {
        // O Baileys repassa a edição com a chave de quem editou, sem conferir a autoria.
        if (!this.#sameAuthor(chat, stored, key)) continue;
        const content = describeMessage({ message: update.message });
        if (!content) continue;
        Object.assign(stored, content, { undecrypted: isUnreadable(update.message) });
        if (update.message.editedMessage) stored.edited = true;
      } else continue;
      this.#publish(chat, stored);
    }
  }

  setStatus(chatJid: string, id: string, status: MessageStatus): void {
    const jid = this.#canonical(chatJid);
    if (!jid) return;
    const chat = this.#chats.get(jid);
    const stored = chat?.messages.get(id);
    if (!chat || !stored) {
      const key = `${jid}|${id}`;
      setBounded(this.#earlyStatuses, key, furthest(this.#earlyStatuses.get(key) ?? null, status), MAX_EARLY_STATUSES);
      return;
    }
    const next = furthest(stored.status, status);
    if (!stored.fromMe || next === stored.status) return;
    stored.status = next;
    this.#publish(chat, stored);
  }

  /** Nos grupos, a leitura em outro aparelho nosso chega como recibo do próprio usuário. */
  applyReceipts(updates: MessageUserReceiptUpdate[]): void {
    for (const { key, receipt } of updates) {
      const jid = this.#chatJid(key);
      if (jid && key.id && this.#isOwnRead(receipt)) this.#readElsewhere(jid, key.id);
    }
  }

  applyGroups(groups: Partial<GroupMetadata>[]): void {
    this.#saveContacts(groups.map(({ id, subject }) => ({ id, name: subject })), false);
    for (const { id, participants } of groups) {
      if (!id || !participants) continue;
      const admins = participants.filter(({ admin }) => admin);
      this.#learnParticipants(admins);
      this.#admins.set(jidNormalizedUser(id), new Set(admins.map((participant) => jidNormalizedUser(participant.id))));
      this.#settleRevokes(jidNormalizedUser(id));
    }
  }

  updateParticipants(update: { id: string; participants: GroupParticipant[]; action: ParticipantAction }): void {
    const admins = this.#admins.get(jidNormalizedUser(update.id));
    // Sem a lista completa, uma mudança isolada não diz quem são os administradores.
    if (!admins) return;
    this.#learnParticipants(update.participants);
    for (const participant of update.participants) {
      const jid = this.#canonical(participant.id);
      if (!jid) continue;
      if (update.action === "promote") admins.add(jid);
      if (update.action === "demote" || update.action === "remove")
        for (const admin of admins) if (this.#canonical(admin) === jid) admins.delete(admin);
    }
  }

  /** Contatos ao vivo: `name` presente e vazio indica que o contato saiu da agenda. */
  upsertContacts(contacts: Partial<Contact>[]): void {
    this.#saveContacts(contacts, true);
  }

  /** No histórico e nos grupos, `name` vazio só indica que o nome não foi informado. */
  #saveContacts(contacts: Partial<Contact>[], emptyNameRemoves: boolean): void {
    let changed = false;
    for (const contact of contacts) {
      if (!contact.id) continue;
      if (contact.phoneNumber) this.learnMapping(contact.lid ?? contact.id, contact.phoneNumber);
      else if (contact.lid) this.learnMapping(contact.lid, contact.id);
      // O histórico usa o nome de usuário, escolhido pela pessoa, quando não há contato salvo.
      const saved = contact.name && contact.name !== contact.username ? contact.name : undefined;
      const names = { name: saved, notify: contact.notify || contact.verifiedName || contact.username };
      const removed = emptyNameRemoves && "name" in contact && !contact.name;
      changed = this.#rename(contact.id, names, removed) || changed;
    }
    if (changed) this.#notify(true);
  }

  learnMapping(lidJid: string, pnJid: string): void {
    const lid = jidNormalizedUser(lidJid);
    const pn = jidNormalizedUser(pnJid);
    if (!isLid(lid) || !isPn(pn) || this.#pnByLid.get(lid) === pn) return;
    setBounded(this.#pnByLid, lid, pn, MAX_IDENTITIES);

    const names = this.#names.get(lid);
    if (names) {
      this.#names.delete(lid);
      const known = this.#names.get(pn);
      this.#names.set(pn, { name: known?.name || names.name, notify: known?.notify || names.notify });
    }
    this.#moveChat(lid, pn);
    this.#moveEarly(lid, pn);
  }

  #moveChat(lid: string, pn: string): void {
    const source = this.#chats.get(lid);
    if (!source) return;
    this.#chats.delete(lid);
    const target = this.#chat(pn);
    for (const [id, message] of source.messages) {
      const existing = target.messages.get(id);
      if (!existing) {
        target.messages.set(id, message);
        continue;
      }
      if (message.status) existing.status = furthest(existing.status, message.status);
      // A mesma mensagem nas duas conversas conta uma vez.
      if (message.unread && existing.unread) source.unread = Math.max(0, source.unread - 1);
      existing.unread ||= message.unread;
    }
    this.#trimMessages(target);
    target.unread += source.unread;
    target.received = Math.max(target.received, source.received);
    this.#touch(target, source.lastActivity);
    this.#emit({ type: "moved", from: lid, to: pn });
    this.#notify(true);
  }

  /** Confirmações que chegaram por LID valem para a mensagem guardada por número. */
  #moveEarly(lid: string, pn: string): void {
    const prefix = `${lid}|`;
    for (const [key, status] of [...this.#earlyStatuses]) {
      if (!key.startsWith(prefix)) continue;
      this.#earlyStatuses.delete(key);
      this.setStatus(pn, key.slice(prefix.length), status);
    }
    for (const key of [...this.#earlyReads.keys()]) {
      if (!key.startsWith(prefix)) continue;
      this.#earlyReads.delete(key);
      this.#readElsewhere(pn, key.slice(prefix.length));
    }
  }

  removeChats(jids: string[]): void {
    for (const jid of jids) this.#chats.delete(this.#canonical(jid) ?? "");
    this.#notify(true);
  }

  deleteMessages(keys: WAMessageKey[]): void {
    for (const key of keys) {
      const chat = this.#chats.get(this.#chatJid(key) ?? "");
      const stored = chat?.messages.get(key.id ?? "");
      if (!chat || !stored) continue;
      chat.messages.delete(stored.id);
      if (stored.unread) chat.unread = Math.max(0, chat.unread - 1);
    }
    this.#notify(true);
  }

  markRead(jid: string): void {
    const chat = this.#chats.get(this.#canonical(jid) ?? "");
    if (!chat?.unread) return;
    chat.unread = 0;
    for (const message of chat.messages.values()) message.unread = false;
    this.#notify(false);
  }

  /** Abre uma conversa vazia, por exemplo ao iniciar por número. */
  ensureChat(jid: string): string {
    const canonical = this.#canonical(jid);
    if (!canonical) throw new Error("unsupported_chat");
    if (!this.#chats.has(canonical)) {
      this.#touch(this.#chat(canonical, Date.now()), Date.now());
      this.#notify(false);
    }
    return canonical;
  }

  resolveChat(jid: string): string | null {
    return this.#chats.get(this.#canonical(jid) ?? "")?.id ?? null;
  }

  listChats(): ChatDTO[] {
    return [...this.#chats.values()]
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((chat) => {
        const last = this.#sorted(chat).at(-1);
        return {
          id: chat.id,
          name: this.#displayName(chat.id),
          isGroup: isGroup(chat.id),
          unread: chat.unread,
          received: chat.received,
          lastActivity: chat.lastActivity,
          preview: last ? `${last.fromMe ? "Você: " : ""}${last.text.slice(0, 120)}` : null,
        };
      });
  }

  getMessages(jid: string): MessageDTO[] {
    const chat = this.#chats.get(this.#canonical(jid) ?? "");
    return chat ? this.#sorted(chat).map((message) => this.#toDTO(chat, message)) : [];
  }

  getMessage(jid: string, id: string): MessageDTO | null {
    const chat = this.#chats.get(this.#canonical(jid) ?? "");
    const message = chat?.messages.get(id);
    return chat && message ? this.#toDTO(chat, message) : null;
  }

  getRawMessage(key: WAMessageKey): proto.IMessage | undefined {
    const message = this.#chats.get(this.#chatJid(key) ?? "")?.messages.get(key.id ?? "");
    return message && message.fromMe === Boolean(key.fromMe) ? message.raw : undefined;
  }

  clear(): void {
    this.#chats.clear();
    this.#names.clear();
    this.#pnByLid.clear();
    this.#earlyStatuses.clear();
    this.#earlyReads.clear();
    this.#admins.clear();
    this.#self.clear();
    this.#notify(true);
  }

  #insert(message: WAMessage): { chat: StoredChat; stored: StoredMessage; isNew: boolean } | null {
    const { key } = message;
    // Status publicado em grupo usa o JID do grupo, mas não faz parte da conversa.
    if (message.isGroupStatus || message.statusKind) return null;
    const jid = this.#chatJid(key);
    const content = describeMessage(message);
    if (!jid || !key.id || !content) return null;

    const fromMe = Boolean(key.fromMe);
    const senderJid = fromMe ? null : this.#senderJid(key, jid);
    if (senderJid && message.pushName) this.#rename(senderJid, { notify: message.pushName });

    const timestamp = toMillis(message.messageTimestamp);
    const chat = this.#chat(jid, timestamp);
    const earlyKey = `${jid}|${key.id}`;
    const early = this.#earlyStatuses.get(earlyKey);
    this.#earlyStatuses.delete(earlyKey);
    const reported = typeof message.status === "number" ? STATUS_BY_CODE[message.status] : undefined;
    let status: MessageStatus | null = fromMe ? (reported ?? "sent") : null;
    if (status && early) status = furthest(status, early);

    const existing = chat.messages.get(key.id);
    if (existing) {
      // Id repetido por outra pessoa: não pode completar nem alterar a mensagem original.
      if (!this.#sameAuthor(chat, existing, key)) return null;
      if (status) existing.status = furthest(existing.status, status);
      if (existing.undecrypted && message.message) Object.assign(existing, content, { undecrypted: isUnreadable(message.message) });
      return { chat, stored: existing, isNew: false };
    }
    const stored: StoredMessage = {
      id: key.id,
      fromMe,
      senderJid,
      ...content,
      edited: false,
      timestamp,
      status,
      undecrypted: isUnreadable(message.message),
      unread: false,
      raw: fromMe && !isTruncated(content.text) ? (message.message ?? undefined) : undefined,
    };
    chat.messages.set(key.id, stored);
    this.#trimMessages(chat);
    this.#touch(chat, timestamp);
    return { chat, stored, isNew: true };
  }

  #sameAuthor(chat: StoredChat, stored: StoredMessage, key: WAMessageKey): boolean {
    if (stored.fromMe || key.fromMe) return stored.fromMe === Boolean(key.fromMe);
    if (!isGroup(chat.id)) return true;
    const author = this.#senderJid(key, chat.id);
    return author !== null && author === this.#canonical(stored.senderJid);
  }

  #mayRevoke(chat: StoredChat, stored: StoredMessage, key: WAMessageKey): boolean {
    if (this.#sameAuthor(chat, stored, key)) return true;
    if (!isGroup(chat.id)) return false;
    if (key.fromMe) return true;
    const actor = this.#senderJid(key, chat.id);
    if (!actor) return false;
    if (this.#admins.has(chat.id)) return this.#isAdmin(chat.id, actor);
    // Após reconectar, a exclusão pode chegar antes da lista de administradores.
    stored.revokeRequests ??= new Set();
    if (stored.revokeRequests.size < MAX_REVOKE_REQUESTS) stored.revokeRequests.add(actor);
    return false;
  }

  #revoke(stored: StoredMessage): void {
    Object.assign(stored, { text: "[Mensagem apagada]", placeholder: true, undecrypted: false, raw: undefined });
  }

  #settleRevokes(group: string): void {
    const chat = this.#chats.get(group);
    for (const stored of chat?.messages.values() ?? []) {
      if (!chat || !stored.revokeRequests) continue;
      const allowed = [...stored.revokeRequests].some((actor) => this.#isAdmin(group, actor));
      delete stored.revokeRequests;
      if (!allowed) continue;
      this.#revoke(stored);
      this.#publish(chat, stored);
    }
  }

  #isAdmin(group: string, jid: string): boolean {
    const person = this.#canonical(jid);
    return [...(this.#admins.get(group) ?? [])].some((admin) => this.#canonical(admin) === person);
  }

  #learnParticipants(participants: GroupParticipant[]): void {
    for (const { id, lid, phoneNumber } of participants) this.#learnPair(id, phoneNumber ?? lid);
  }

  #isOwnRead(receipt: proto.IUserReceipt): boolean {
    if (!receipt.readTimestamp && !receipt.playedTimestamp) return false;
    const reader = this.#canonical(receipt.userJid);
    return reader !== null && [...this.#self].some((jid) => this.#canonical(jid) === reader);
  }

  /** O usuário leu a mensagem em outro aparelho antes de ela chegar aqui. */
  #alreadyRead(message: WAMessage, chatJid: string): boolean {
    const early = this.#earlyReads.delete(`${chatJid}|${message.key.id}`);
    const reported = typeof message.status === "number" && STATUS_BY_CODE[message.status] === "read";
    return early || reported || Boolean(message.userReceipt?.some((receipt) => this.#isOwnRead(receipt)));
  }

  #readElsewhere(chatJid: string, id: string): void {
    const chat = this.#chats.get(chatJid);
    const stored = chat?.messages.get(id);
    if (!chat || !stored) {
      setBounded(this.#earlyReads, `${chatJid}|${id}`, true, MAX_EARLY_STATUSES);
      return;
    }
    if (!stored.unread) return;
    stored.unread = false;
    chat.unread = Math.max(0, chat.unread - 1);
    this.#notify(false);
  }

  /** JID canônico de pessoa ou grupo; null para status, canais, listas e outros. */
  #canonical(jid: string | null | undefined): string | null {
    const normalized = jidNormalizedUser(jid ?? undefined);
    if (normalized === WHATSAPP_SERVICE) return null;
    if (isLid(normalized)) return this.#pnByLid.get(normalized) ?? normalized;
    return isPn(normalized) || isGroup(normalized) ? normalized : null;
  }

  #chatJid(key: WAMessageKey): string | null {
    this.#learnPair(key.remoteJid, key.remoteJidAlt);
    return this.#canonical(key.remoteJid);
  }

  #senderJid(key: WAMessageKey, chatJid: string): string | null {
    if (!isGroup(chatJid)) return chatJid;
    this.#learnPair(key.participant, key.participantAlt);
    return this.#canonical(key.participant);
  }

  #learnPair(a: string | null | undefined, b: string | null | undefined): void {
    if (!a || !b) return;
    if (isLid(a)) this.learnMapping(a, b);
    else if (isLid(b)) this.learnMapping(b, a);
  }

  #chat(jid: string, activity = 0): StoredChat {
    const existing = this.#chats.get(jid);
    if (existing) return existing;
    if (this.#chats.size >= this.#limits.chats) {
      let oldest: StoredChat | undefined;
      for (const chat of this.#chats.values()) if (!oldest || chat.lastActivity < oldest.lastActivity) oldest = chat;
      if (oldest) this.#chats.delete(oldest.id);
    }
    const chat: StoredChat = { id: jid, messages: new Map(), unread: 0, received: 0, lastActivity: activity };
    this.#chats.set(jid, chat);
    return chat;
  }

  #touch(chat: StoredChat, timestamp: number): void {
    chat.lastActivity = Math.max(chat.lastActivity, timestamp);
  }

  #trimMessages(chat: StoredChat): void {
    const excess = chat.messages.size - this.#limits.messagesPerChat;
    if (excess <= 0) return;
    for (const message of this.#sorted(chat).slice(0, excess)) chat.messages.delete(message.id);
  }

  #sorted(chat: StoredChat): StoredMessage[] {
    return [...chat.messages.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  #rename(rawJid: string, next: ContactNames, removeSaved = false): boolean {
    const jid = this.#canonical(rawJid);
    if (!jid) return false;
    const current = this.#names.get(jid);
    const name = cleanName(next.name) || (removeSaved ? undefined : current?.name);
    const notify = cleanName(next.notify) || current?.notify;
    if (name === current?.name && notify === current?.notify) return false;
    setBounded(this.#names, jid, { name, notify }, MAX_IDENTITIES);
    return true;
  }

  #displayName(jid: string): string {
    const names = this.#names.get(jid);
    if (names?.name) return names.name;
    if (isGroup(jid)) return "Grupo sem nome";
    const phone = isPn(jid) ? `+${jidDecode(jid)?.user ?? ""}` : null;
    // Como no WhatsApp, o til marca um nome escolhido pela pessoa, não salvo pelo usuário.
    if (names?.notify) return `~${names.notify} · ${phone ?? "número não visível"}`;
    return phone ?? "Contato sem número visível";
  }

  #toDTO(chat: StoredChat, message: StoredMessage): MessageDTO {
    const sender = message.senderJid && isGroup(chat.id) ? this.#displayName(this.#canonical(message.senderJid) ?? "") : null;
    const { id, fromMe, text, placeholder, edited, timestamp, status } = message;
    return { id, fromMe, sender, text, placeholder, edited, timestamp, status };
  }

  #publish(chat: StoredChat, message: StoredMessage): void {
    this.#emit({ type: "message", chatId: chat.id, message: this.#toDTO(chat, message) });
    this.#notify(false);
  }

  /** Agrupa rajadas em uma única lista de conversas. */
  #notify(refresh: boolean): void {
    this.#refreshNeeded ||= refresh;
    if (this.#notifyTimer) return;
    this.#notifyTimer = setTimeout(() => {
      this.#notifyTimer = null;
      this.#emit({ type: "chats", chats: this.listChats() });
      if (this.#refreshNeeded) this.#emit({ type: "refresh" });
      this.#refreshNeeded = false;
    }, NOTIFY_DELAY_MS);
    this.#notifyTimer.unref?.();
  }
}
