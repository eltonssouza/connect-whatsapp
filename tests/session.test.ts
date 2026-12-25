import { type WAMessage, WAMessageStubType } from "baileys";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKOFF } from "@/server/whatsapp/close-policy";
import { MessageStore } from "@/server/whatsapp/message-store";
import { LINK_TIMEOUT_MS, LOOKUP_TIMEOUT_MS, SEND_TIMEOUT_MS, WhatsAppSession } from "@/server/whatsapp/session";
import { FakeAuth, FakeSocket } from "./fake-socket";

const CHAT = "5511987654321@s.whatsapp.net";
let sockets: FakeSocket[];
let auth: FakeAuth;
let store: MessageStore;
let session: WhatsAppSession;

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  auth = new FakeAuth();
  store = new MessageStore(() => {});
  session = new WhatsAppSession({
    auth,
    store,
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket.asSocket();
    },
    fetchVersion: async () => undefined,
    emit: () => {},
    logger: pino({ level: "silent" }),
    random: () => 0.5,
  });
});
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);
const last = () => sockets.at(-1)!;
const status = () => session.snapshot.status;

async function startLinked() {
  auth.linked = true;
  await session.start();
  await settle();
  last().open();
  await settle();
}

describe("início", () => {
  it("não conecta sem sessão vinculada", async () => {
    await session.start();
    await settle();
    expect(sockets).toHaveLength(0);
    expect(status()).toBe("idle");
  });
  it("reconecta sozinho quando já existe sessão", async () => {
    await startLinked();
    expect(session.snapshot).toMatchObject({ status: "connected", linked: true, user: { name: "Eu", phone: "+5511900000000" } });
  });
});

describe("vínculo", () => {
  it("mostra o QR e passa por 515 até conectar", async () => {
    await session.link({ method: "qr" });
    await settle();
    last().emit("connection.update", { qr: "QR-1" });
    expect(session.snapshot).toMatchObject({ status: "waiting_qr", qr: "QR-1" });
    auth.linked = true;
    last().emit("creds.update", {});
    last().emit("connection.update", { isNewLogin: true });
    expect(session.snapshot).toMatchObject({ status: "connecting", qr: null, linked: true });
    last().close(515);
    await settle();
    expect(sockets).toHaveLength(2);
    last().open();
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS + 1);
    expect(status()).toBe("connected");
    expect(auth.save).toHaveBeenCalled();
  });

  it("pede um único código de pareamento quando o socket está pronto", async () => {
    await session.link({ method: "code", phone: "5511987654321" });
    await settle();
    expect(last().requestPairingCode).not.toHaveBeenCalled();
    last().emit("connection.update", { qr: "QR-1" });
    last().emit("connection.update", { qr: "QR-2" });
    await settle();
    expect(last().requestPairingCode).toHaveBeenCalledExactlyOnceWith("5511987654321");
    expect(session.snapshot).toMatchObject({ status: "waiting_code", pairingCode: "ABCD1234", qr: null });
  });

  it("informa quando o WhatsApp recusa o código", async () => {
    await session.link({ method: "code", phone: "5511987654321" });
    await settle();
    last().requestPairingCode.mockRejectedValue(new Error("rate-overlimit"));
    last().emit("connection.update", { qr: "QR-1" });
    await settle();
    expect(session.snapshot).toMatchObject({ status: "error", reason: "pairing_code_failed", linked: false });
  });

  it("para sozinho quando ninguém conclui o vínculo", async () => {
    await session.link({ method: "qr" });
    await settle();
    last().emit("connection.update", { qr: "QR-1" });
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS);
    expect(session.snapshot).toMatchObject({ status: "error", reason: "link_expired", qr: null });
    expect(last().end).toHaveBeenCalled();
    expect(auth.clear).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS * 2);
    expect(sockets).toHaveLength(1);
  });

  it("trata o fim dos QR codes como vínculo expirado", async () => {
    await session.link({ method: "qr" });
    await settle();
    last().emit("connection.update", { qr: "QR-1" });
    last().close(408);
    await vi.advanceTimersByTimeAsync(BACKOFF.maxMs);
    expect(session.snapshot).toMatchObject({ status: "error", reason: "link_expired" });
    expect(sockets).toHaveLength(1);
  });

  it("cancela e volta ao início", async () => {
    await session.link({ method: "qr" });
    await settle();
    await session.cancelLink();
    expect(status()).toBe("idle");
    expect(last().end).toHaveBeenCalled();
  });

  it("trocar de método substitui a tentativa anterior", async () => {
    await session.link({ method: "qr" });
    await settle();
    const first = last();
    await session.link({ method: "code", phone: "5511987654321" });
    await settle();
    first.emit("connection.update", { qr: "ANTIGO" });
    expect(sockets).toHaveLength(2);
    expect(session.snapshot).toMatchObject({ status: "connecting", qr: null });
  });

  it("recusa novo vínculo com sessão ativa", async () => {
    await startLinked();
    await expect(session.link({ method: "qr" })).rejects.toMatchObject({ code: "already_linked" });
    expect(auth.clear).not.toHaveBeenCalled();
  });
});

describe("quedas de conexão", () => {
  it("reconecta com espera crescente", async () => {
    await startLinked();
    last().close(428);
    expect(session.snapshot).toMatchObject({ status: "reconnecting", retryAt: Date.now() + BACKOFF.baseMs });
    await vi.advanceTimersByTimeAsync(BACKOFF.baseMs - 1);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    last().close(428);
    expect(session.snapshot.retryAt).toBe(Date.now() + BACKOFF.baseMs * 2);
  });

  it("515 repetido não vira laço imediato", async () => {
    await startLinked();
    last().close(515);
    await settle();
    expect(sockets).toHaveLength(2);
    last().close(515);
    await settle();
    expect(sockets).toHaveLength(2);
    expect(status()).toBe("reconnecting");
  });

  it("logout pelo celular apaga a sessão e não reconecta", async () => {
    await startLinked();
    store.ensureChat(CHAT);
    last().close(401);
    await vi.advanceTimersByTimeAsync(BACKOFF.maxMs * 3);
    expect(session.snapshot).toMatchObject({ status: "logged_out", linked: false, user: null });
    expect(auth.clear).toHaveBeenCalledOnce();
    expect(store.listChats()).toEqual([]);
    expect(sockets).toHaveLength(1);
  });

  it("conexão substituída espera decisão do usuário", async () => {
    await startLinked();
    last().close(440);
    await vi.advanceTimersByTimeAsync(BACKOFF.maxMs * 3);
    expect(status()).toBe("replaced");
    expect(sockets).toHaveLength(1);
    expect(auth.clear).not.toHaveBeenCalled();
    await session.reconnect();
    await settle();
    expect(sockets).toHaveLength(2);
  });

  it("ignora eventos de sockets antigos", async () => {
    await startLinked();
    const old = last();
    old.close(428);
    await vi.advanceTimersByTimeAsync(BACKOFF.baseMs);
    last().open();
    auth.save.mockClear();
    old.close(401);
    old.emit("creds.update", {});
    old.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "x", remoteJid: CHAT }, message: { conversation: "x" } }] });
    await settle();
    expect(status()).toBe("connected");
    expect(auth.clear).not.toHaveBeenCalled();
    expect(auth.save).not.toHaveBeenCalled();
    expect(store.listChats()).toEqual([]);
  });
});

describe("desconectar", () => {
  it("avisa o WhatsApp, apaga a sessão e ignora o 401 resultante", async () => {
    await startLinked();
    const socket = last();
    socket.logout.mockImplementation(async () => {
      expect(socket.end).not.toHaveBeenCalled();
      socket.close(401);
    });
    await expect(session.logout()).resolves.toEqual({ remoteLogout: true });
    expect(session.snapshot).toMatchObject({ status: "idle", linked: false });
    expect(auth.clear).toHaveBeenCalledOnce();
  });
  it("apaga localmente e informa quando não alcança o WhatsApp", async () => {
    await startLinked();
    last().logout.mockRejectedValue(new Error("offline"));
    await expect(session.logout()).resolves.toEqual({ remoteLogout: false });
    expect(auth.clear).toHaveBeenCalledOnce();
  });
});

describe("envio", () => {
  const reply = (id: string) => ({ key: { id, remoteJid: CHAT, fromMe: true }, message: { conversation: id }, messageTimestamp: 1, status: 1 });

  it("envia em série e confirma pelo ack do servidor", async () => {
    await startLinked();
    store.ensureChat(CHAT);
    let release = () => {};
    last().sendMessage.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(reply("1")); }));
    last().sendMessage.mockResolvedValueOnce(reply("2"));
    const first = session.sendText(CHAT, "um");
    const second = session.sendText(CHAT, "dois");
    await settle();
    expect(last().sendMessage).toHaveBeenCalledTimes(1);
    release();
    expect((await first).message).toMatchObject({ id: "1", fromMe: true, status: "pending" });
    await second;
    expect(last().sendMessage).toHaveBeenLastCalledWith(CHAT, { text: "dois" });
    last().ws.emit("CB:ack,class:message", { attrs: { id: "1", from: CHAT } });
    expect(store.getMessages(CHAT).find((m) => m.id === "1")?.status).toBe("sent");
  });

  it("um envio travado expira e não bloqueia o próximo", async () => {
    await startLinked();
    store.ensureChat(CHAT);
    last().sendMessage.mockImplementationOnce(() => new Promise(() => {}));
    last().sendMessage.mockResolvedValueOnce(reply("2"));
    const first = expect(session.sendText(CHAT, "um")).rejects.toMatchObject({ code: "timeout" });
    const second = session.sendText(CHAT, "dois");
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    await first;
    expect((await second).message.id).toBe("2");
  });

  it("recusa sem conexão, sem conversa e em falha do Baileys", async () => {
    await expect(session.sendText(CHAT, "x")).rejects.toMatchObject({ code: "not_connected" });
    await startLinked();
    await expect(session.sendText(CHAT, "x")).rejects.toMatchObject({ code: "chat_not_found" });
    store.ensureChat(CHAT);
    last().sendMessage.mockRejectedValue(new Error("detalhe interno"));
    await expect(session.sendText(CHAT, "x")).rejects.toMatchObject({ code: "send_failed" });
  });

  it("abre conversa só com número registrado", async () => {
    await startLinked();
    last().onWhatsApp.mockResolvedValueOnce([]);
    await expect(session.startChat("5511987654321")).rejects.toMatchObject({ code: "number_not_found" });
    last().onWhatsApp.mockResolvedValueOnce([{ jid: "42@lid", exists: true }]);
    await expect(session.startChat("5511987654321")).resolves.toBe(CHAT);
    expect(store.resolveChat("42@lid")).toBe(CHAT);
    expect(last().sendMessage).not.toHaveBeenCalled();
  });
});

describe("eventos do Baileys", () => {
  const LID = "998877@lid";
  const GROUP = "120363@g.us";
  const A = "5511222222222@s.whatsapp.net";
  const B = "5511333333333@s.whatsapp.net";
  const received = (id: string, key: Partial<WAMessage["key"]> = {}): WAMessage => ({
    key: { id, remoteJid: CHAT, fromMe: false, ...key },
    message: { conversation: `texto ${id}` },
    messageTimestamp: 1_700_000_000,
  });
  const texts = (jid: string) => store.getMessages(jid).map((m) => m.text);
  const buffered = async (work: () => void) => {
    last().ev.buffer();
    work();
    last().ev.flush();
    await settle();
  };

  it("resolve os LIDs do histórico mesmo que o buffer descarte os vínculos", async () => {
    await startLinked();
    last().knownMappings.set(LID, CHAT);
    await buffered(() =>
      last().emit("messaging-history.set", {
        chats: [{ id: LID }],
        contacts: [],
        messages: [received("a", { remoteJid: LID })],
        lidPnMappings: [{ lid: LID, pn: CHAT }],
      }),
    );
    expect(store.listChats().map((chat) => chat.id)).toEqual([CHAT]);
  });

  it("entrega por LID a confirmação de uma mensagem enviada por número", async () => {
    await startLinked();
    store.upsertMessages([{ ...received("a", { fromMe: true }), status: 2 }]);
    last().knownMappings.set(LID, CHAT);
    last().emit("messages.update", [{ key: { id: "a", remoteJid: LID, fromMe: true }, update: { status: 3 } }]);
    await settle();
    expect(store.getMessages(CHAT)[0]?.status).toBe("delivered");
  });

  it("mantém a ordem enquanto uma consulta está pendente", async () => {
    await startLinked();
    let release = () => {};
    last().getPNsForLIDs.mockImplementationOnce(
      (lids) => new Promise((resolve) => { release = () => resolve([{ lid: lids[0]!, pn: CHAT }]); }),
    );
    last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: LID })] });
    last().emit("messages.update", [
      { key: { id: "a", remoteJid: CHAT, fromMe: false }, update: { message: { editedMessage: { message: { conversation: "editada" } } } } },
    ]);
    last().emit("messages.upsert", { type: "notify", messages: [received("b")] });
    await settle();
    expect(store.listChats()).toEqual([]);
    release();
    await settle();
    expect(texts(CHAT)).toEqual(["editada", "texto b"]);
  });

  it("não perde mensagens quando a consulta falha ou trava", async () => {
    await startLinked();
    last().getPNsForLIDs.mockRejectedValueOnce(new Error("disco"));
    last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: LID })] });
    await settle();
    expect(texts(LID)).toEqual(["texto a"]);
    last().getPNsForLIDs.mockImplementationOnce(() => new Promise(() => {}));
    last().emit("messages.upsert", { type: "notify", messages: [received("b", { remoteJid: LID })] });
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS);
    expect(texts(LID)).toEqual(["texto a", "texto b"]);
  });

  it("ignora o vínculo vindo de um socket substituído, sem perder a mensagem já recebida", async () => {
    await startLinked();
    let release = () => {};
    last().getPNsForLIDs.mockImplementationOnce(
      (lids) => new Promise((resolve) => { release = () => resolve([{ lid: lids[0]!, pn: CHAT }]); }),
    );
    last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: LID })] });
    last().close(428);
    await vi.advanceTimersByTimeAsync(BACKOFF.baseMs);
    release();
    await settle();
    expect(store.resolveChat(LID)).toBe(LID);
    expect(texts(LID)).toEqual(["texto a"]);
  });

  it("descarta eventos pendentes quando a sessão é apagada", async () => {
    await startLinked();
    let release = () => {};
    last().getPNsForLIDs.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(null); }));
    last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: LID })] });
    await settle();
    await session.logout();
    release();
    await settle();
    expect(store.listChats()).toEqual([]);
  });

  it("conta como não lidas as mensagens recebidas com o aplicativo desligado", async () => {
    await startLinked();
    last().emit("messages.upsert", { type: "append", messages: [received("a"), received("b", { fromMe: true })] });
    expect(store.listChats()[0]?.unread).toBe(1);
  });

  it("não conta as que já foram lidas em outro aparelho", async () => {
    await startLinked();
    await buffered(() => {
      last().emit("messages.upsert", { type: "append", messages: [received("a")] });
      last().emit("messages.update", [{ key: received("a").key, update: { status: 4 } }]);
      last().emit("messages.upsert", { type: "append", messages: [received("g", { remoteJid: GROUP, participant: A })] });
      // Nos grupos, o Baileys informa a leitura com a chave marcada como própria.
      last().emit("message-receipt.update", [
        { key: { id: "g", remoteJid: GROUP, fromMe: true, participant: "777@lid" }, receipt: { userJid: "777@lid", readTimestamp: 1 } },
      ]);
    });
    expect(store.listChats().map((chat) => chat.unread)).toEqual([0, 0]);
  });

  it("a leitura por outra pessoa do grupo não zera o contador", async () => {
    await startLinked();
    last().emit("messages.upsert", { type: "append", messages: [received("g", { remoteJid: GROUP, participant: A })] });
    last().emit("message-receipt.update", [
      { key: { id: "g", remoteJid: GROUP, fromMe: true, participant: B }, receipt: { userJid: B, readTimestamp: 1 } },
    ]);
    expect(store.listChats()[0]?.unread).toBe(1);
  });

  describe("quando a conexão cai com eventos no buffer", () => {
    const edit = (id: string, remoteJid = CHAT) => ({
      key: received(id, { remoteJid }).key,
      update: { message: { editedMessage: { message: { conversation: `editada ${id}` } } } },
    });

    it("aplica uma única vez a mensagem comum e a edição retida", async () => {
      await startLinked();
      const upsert = vi.spyOn(store, "upsertMessages");
      const update = vi.spyOn(store, "updateMessages");
      const socket = last();
      // Como no Baileys: o encerramento descarta o buffer e os ouvintes.
      socket.end.mockImplementation(async () => socket.ev.destroy());
      socket.ev.buffer();
      socket.emit("messages.upsert", { type: "notify", messages: [received("a"), received("b")] });
      socket.emit("messages.update", [edit("a")]);
      socket.close(428);
      await settle();
      expect(texts(CHAT)).toEqual(["editada a", "texto b"]);
      expect(store.listChats()[0]?.unread).toBe(2);
      expect(upsert).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledOnce();
      expect(status()).toBe("reconnecting");
      await vi.advanceTimersByTimeAsync(BACKOFF.baseMs);
      expect(sockets).toHaveLength(2);
    });

    it("entrega a edição retida mesmo sem mais nada no buffer", async () => {
      await startLinked();
      last().emit("messages.upsert", { type: "notify", messages: [received("a")] });
      last().ev.buffer();
      last().emit("messages.update", [edit("a")]);
      last().close(428);
      expect(texts(CHAT)).toEqual(["editada a"]);
    });

    it("aplica depois da consulta de LID pendente", async () => {
      await startLinked();
      last().ev.buffer();
      last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: LID })] });
      last().emit("messages.update", [edit("a", LID)]);
      last().close(428);
      await settle();
      expect(texts(LID)).toEqual(["editada a"]);
    });

    it("não guarda nada depois de um logout pelo celular", async () => {
      await startLinked();
      last().ev.buffer();
      last().emit("messages.upsert", { type: "notify", messages: [received("a"), received("b", { remoteJid: LID })] });
      last().close(401);
      await settle();
      expect(status()).toBe("logged_out");
      expect(store.listChats()).toEqual([]);
    });
  });

  it("uma falha ao aplicar um evento não derruba os seguintes", async () => {
    await startLinked();
    vi.spyOn(store, "upsertMessages").mockImplementationOnce(() => {
      throw new Error("inesperado");
    });
    expect(() => last().emit("messages.upsert", { type: "notify", messages: [received("a")] })).not.toThrow();
    last().emit("messages.upsert", { type: "notify", messages: [received("b")] });
    expect(texts(CHAT)).toEqual(["texto b"]);
  });

  describe("com a mensagem ainda no buffer", () => {
    const from = (participant: string, id = "a") => received(id, { remoteJid: GROUP, participant });
    const edit = (participant: string) => ({
      key: from(participant).key,
      update: { message: { editedMessage: { message: { conversation: "editada" } } } },
    });
    const revoke = (participant: string) => ({
      key: from(participant).key,
      update: { message: null, messageStubType: WAMessageStubType.REVOKE, key: from(participant, "revoke").key },
    });
    const receive = (update: () => void) =>
      buffered(() => {
        last().emit("messages.upsert", { type: "append", messages: [from(A)] });
        update();
      });

    it.each([
      ["edite", () => last().emit("messages.update", [edit(B)])],
      ["apague", () => last().emit("messages.update", [revoke(B)])],
      ["substitua", () => last().emit("messages.upsert", { type: "append", messages: [{ ...from(B), message: { conversation: "forjada" } }] })],
    ])("impede que outro membro %s a mensagem", async (_name, attack) => {
      await startLinked();
      await receive(attack);
      expect(texts(GROUP)).toEqual(["texto a"]);
    });

    it("aceita a edição do autor e a exclusão por administrador", async () => {
      await startLinked();
      await receive(() => last().emit("messages.update", [edit(A)]));
      expect(texts(GROUP)).toEqual(["editada"]);
      last().emit("groups.update", [{ id: GROUP, participants: [{ id: B, admin: "admin" }] }]);
      await buffered(() => last().emit("messages.update", [revoke(B)]));
      last().emit("connection.update", { isOnline: true });
      expect(texts(GROUP)).toEqual(["[Mensagem apagada]"]);
    });
  });

  it("aprende os administradores ao conectar", async () => {
    auth.linked = true;
    await session.start();
    await settle();
    last().groupFetchAllParticipating.mockResolvedValue({
      [GROUP]: { id: GROUP, subject: "Família", participants: [{ id: B, admin: "admin" }] },
    });
    last().open();
    await settle();
    last().emit("messages.upsert", { type: "notify", messages: [received("a", { remoteJid: GROUP, participant: A })] });
    last().emit("messages.update", [
      { key: { id: "a", remoteJid: GROUP, fromMe: false, participant: B }, update: { message: null, messageStubType: WAMessageStubType.REVOKE } },
    ]);
    expect(store.listChats()[0]?.name).toBe("Família");
    expect(texts(GROUP)).toEqual(["[Mensagem apagada]"]);
  });
});
