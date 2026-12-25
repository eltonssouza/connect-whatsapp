import { type WAMessage, WAMessageStubType } from "baileys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageStore } from "@/server/whatsapp/message-store";
import type { ServerEvent } from "@/shared/contract";

const PN = "5511987654321@s.whatsapp.net";
const LID = "998877@lid";
const GROUP = "120363@g.us";

function msg(id: string, over: Partial<WAMessage> & { key?: Partial<WAMessage["key"]> } = {}): WAMessage {
  const { key, ...rest } = over;
  return {
    message: { conversation: `texto ${id}` },
    messageTimestamp: 1_700_000_000,
    ...rest,
    key: { id, remoteJid: PN, fromMe: false, ...key },
  };
}

let events: ServerEvent[];
let store: MessageStore;
beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  store = new MessageStore((event) => events.push(event));
});
afterEach(() => vi.useRealTimers());
const ids = (jid: string) => store.getMessages(jid).map((m) => m.id);

describe("mensagens e conversas", () => {
  it("o contador de recebidas muda a cada mensagem nova, mesmo com o de não lidas igual", () => {
    const chat = () => store.listChats()[0]!;
    store.upsertMessages([msg("a")]);
    const before = chat();
    store.markRead(PN);
    store.upsertMessages([msg("b")]);
    expect(chat().unread).toBe(before.unread);
    expect(chat().received).toBeGreaterThan(before.received);
    const after = chat().received;
    store.upsertMessages([msg("b"), msg("c", { key: { fromMe: true } })]);
    expect(chat().received).toBe(after);
    store.removeChats([PN]);
    store.upsertMessages([msg("d")]);
    expect(chat().received).toBeGreaterThan(after);
  });

  it("guarda, conta não lidas e publica mensagens ao vivo", () => {
    store.upsertMessages([msg("a", { pushName: "Ana" })]);
    expect(store.listChats()).toEqual([
      { id: PN, name: "~Ana · +5511987654321", isGroup: false, unread: 1, received: 1, lastActivity: 1_700_000_000_000, preview: "texto a" },
    ]);
    expect(events).toContainEqual({ type: "message", chatId: PN, message: expect.objectContaining({ id: "a", text: "texto a", status: null }) });
    vi.runAllTimers();
    expect(events.filter((e) => e.type === "chats")).toHaveLength(1);
    store.markRead(PN);
    expect(store.listChats()[0]?.unread).toBe(0);
  });

  it("não duplica nem conta de novo a mesma mensagem", () => {
    store.upsertMessages([msg("a")]);
    store.upsertMessages([msg("a")]);
    expect(ids(PN)).toEqual(["a"]);
    expect(store.listChats()[0]?.unread).toBe(1);
  });

  it("não conta como não lidas as próprias mensagens nem o histórico", () => {
    store.upsertMessages([msg("a", { key: { fromMe: true } })]);
    store.applyHistory({ chats: [], contacts: [], messages: [msg("b")] });
    store.upsertMessages([msg("b")]);
    expect(store.listChats()[0]?.unread).toBe(0);
  });

  it("desconta só as mensagens lidas em outro aparelho", () => {
    store.upsertMessages([msg("a"), msg("b"), msg("c")]);
    store.updateMessages([{ key: msg("a").key, update: { status: 4 } }]);
    store.updateMessages([{ key: msg("a").key, update: { status: 4 } }]);
    expect(store.listChats()[0]?.unread).toBe(2);
    store.markRead(PN);
    store.updateMessages([{ key: msg("b").key, update: { status: 4 } }]);
    store.upsertMessages([msg("d")]);
    expect(store.listChats()[0]?.unread).toBe(1);
  });

  it("não conta a mensagem que já chega lida", () => {
    // Forma que o buffer do Baileys dá a uma leitura feita em outro aparelho.
    store.upsertMessages([msg("a", { status: 4 })]);
    store.updateMessages([{ key: msg("b").key, update: { status: 4 } }]);
    store.upsertMessages([msg("b")]);
    expect(store.listChats()[0]?.unread).toBe(0);
  });

  it.each(["status@broadcast", "123@broadcast", "123@newsletter"])("ignora %s", (remoteJid) => {
    store.upsertMessages([msg("a", { key: { remoteJid } })]);
    expect(store.listChats()).toEqual([]);
  });

  it("ordena o histórico, que chega do mais novo para o mais antigo", () => {
    store.applyHistory({
      chats: [{ id: PN, unreadCount: 3 }],
      contacts: [{ id: PN, name: "Ana Souza" }],
      messages: [msg("3", { messageTimestamp: 20 }), msg("2", { messageTimestamp: 10 }), msg("1", { messageTimestamp: 10 })],
    });
    expect(ids(PN)).toEqual(["1", "2", "3"]);
    expect(store.listChats()[0]).toMatchObject({ name: "Ana Souza", unread: 3, preview: "texto 3" });
    vi.runAllTimers();
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["chats", "refresh"]));
    expect(events.some((e) => e.type === "message")).toBe(false);
  });

  it("aplica edição, exclusão e decifração tardia", () => {
    store.upsertMessages([msg("a"), msg("b"), msg("c", { message: undefined, messageStubType: WAMessageStubType.CIPHERTEXT })]);
    store.updateMessages([
      { key: msg("a").key, update: { message: { editedMessage: { message: { conversation: "corrigido" } } } } },
      { key: msg("b").key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } },
      { key: msg("c").key, update: { message: { conversation: "decifrada" } } },
    ]);
    expect(store.getMessages(PN)).toMatchObject([
      { text: "corrigido", edited: true },
      { text: "[Mensagem apagada]", placeholder: true },
      { text: "decifrada", placeholder: false, edited: false },
    ]);
  });
});

describe("LID e número de telefone", () => {
  it("usa o número quando a mensagem traz os dois endereços", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: LID, remoteJidAlt: PN } })]);
    store.upsertMessages([msg("b", { key: { remoteJid: LID } })]);
    store.upsertMessages([msg("c")]);
    expect(store.listChats().map((c) => c.id)).toEqual([PN]);
    expect(ids(LID)).toEqual(["a", "b", "c"]);
  });

  it("une duas conversas já criadas ao descobrir o vínculo", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: LID }, pushName: "Ana", messageTimestamp: 5 })]);
    store.upsertMessages([msg("b", { messageTimestamp: 6 })]);
    expect(store.listChats()).toHaveLength(2);
    store.learnMapping(LID, PN);
    expect(store.listChats()).toEqual([expect.objectContaining({ id: PN, name: "~Ana · +5511987654321", unread: 2 })]);
    expect(ids(PN)).toEqual(["a", "b"]);
    expect(store.resolveChat(LID)).toBe(PN);
    vi.runAllTimers();
    expect(events.some((e) => e.type === "refresh")).toBe(true);
  });

  it("mantém o nome salvo por LID quando o número só tem o nome do perfil", () => {
    store.upsertContacts([{ id: LID, name: "Ana Souza" }]);
    store.upsertMessages([msg("a", { pushName: "Aninha" })]);
    store.learnMapping(LID, PN);
    expect(store.listChats()[0]?.name).toBe("Ana Souza");
  });

  it("leva o status recebido por LID para a mensagem guardada por número", () => {
    store.upsertMessages([msg("a", { key: { fromMe: true }, status: 2 })]);
    store.setStatus(LID, "a", "delivered");
    store.setStatus(LID, "b", "read");
    store.learnMapping(LID, PN);
    store.upsertMessages([msg("b", { key: { fromMe: true }, status: 1 })]);
    expect(store.getMessages(PN).map((m) => m.status)).toEqual(["delivered", "read"]);
  });

  it("avisa a interface quando a conversa muda de endereço", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: LID } })]);
    store.learnMapping(LID, PN);
    expect(events).toContainEqual({ type: "moved", from: LID, to: PN });
  });

  it("ignora o dispositivo no JID", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: "5511987654321:7@s.whatsapp.net" } })]);
    expect(store.listChats()[0]?.id).toBe(PN);
  });

  it("aplica atualização endereçada por LID à conversa por número", () => {
    store.upsertMessages([msg("a", { key: { fromMe: true }, status: 1 })]);
    store.learnMapping(LID, PN);
    store.updateMessages([{ key: { id: "a", remoteJid: LID, fromMe: true }, update: { status: 3 } }]);
    expect(store.getMessages(PN)[0]?.status).toBe("delivered");
  });

  it("não expõe um LID como se fosse telefone", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: LID } })]);
    expect(store.listChats()[0]?.name).toBe("Contato sem número visível");
  });
});

describe("grupos", () => {
  it("mostra o assunto do grupo e o nome de quem enviou", () => {
    store.upsertContacts([{ id: GROUP, name: "Família" }]);
    store.upsertMessages([msg("a", { key: { remoteJid: GROUP, participant: LID, participantAlt: PN }, pushName: "Ana" })]);
    expect(store.listChats()[0]).toMatchObject({ name: "Família", isGroup: true });
    expect(store.getMessages(GROUP)[0]?.sender).toBe("~Ana · +5511987654321");
  });
});

describe("status de entrega", () => {
  const sent = () => msg("a", { key: { fromMe: true }, status: 1 });
  const status = () => store.getMessages(PN)[0]?.status;
  it("só avança", () => {
    store.upsertMessages([sent()]);
    expect(status()).toBe("pending");
    store.setStatus(PN, "a", "read");
    store.setStatus(PN, "a", "sent");
    store.upsertMessages([sent()]);
    expect(status()).toBe("read");
  });
  it("guarda a confirmação que chega antes da mensagem", () => {
    store.setStatus(PN, "a", "sent");
    store.upsertMessages([sent()]);
    expect(status()).toBe("sent");
  });
  it("mostra erro do servidor", () => {
    store.upsertMessages([sent()]);
    store.updateMessages([{ key: sent().key, update: { status: 0 } }]);
    expect(status()).toBe("error");
  });
});

describe("limites e limpeza", () => {
  it("descarta as mensagens e conversas mais antigas", () => {
    store = new MessageStore(() => {}, { chats: 2, messagesPerChat: 2 });
    for (const [i, id] of ["1", "2", "3"].entries()) store.upsertMessages([msg(id, { messageTimestamp: 100 + i })]);
    expect(ids(PN)).toEqual(["2", "3"]);
    store.upsertMessages([msg("x", { key: { remoteJid: "111111@s.whatsapp.net" }, messageTimestamp: 200 })]);
    store.upsertMessages([msg("y", { key: { remoteJid: "222222@s.whatsapp.net" }, messageTimestamp: 201 })]);
    expect(store.listChats().map((c) => c.id)).toEqual(["222222@s.whatsapp.net", "111111@s.whatsapp.net"]);
  });

  it("entrega ao Baileys só o conteúdo original com o mesmo autor", () => {
    store.upsertMessages([msg("a", { key: { fromMe: true } })]);
    expect(store.getRawMessage({ id: "a", remoteJid: PN, fromMe: true })).toEqual({ conversation: "texto a" });
    expect(store.getRawMessage({ id: "a", remoteJid: PN, fromMe: false })).toBeUndefined();
  });

  it("remove mensagens, conversas e tudo", () => {
    store.upsertMessages([msg("a"), msg("b"), msg("g", { key: { remoteJid: GROUP } })]);
    store.deleteMessages([msg("a").key]);
    expect(ids(PN)).toEqual(["b"]);
    store.removeChats([PN]);
    expect(store.resolveChat(PN)).toBeNull();
    store.clear();
    expect(store.listChats()).toEqual([]);
  });

  it("desconta do contador a mensagem não lida que foi apagada", () => {
    store.upsertMessages([msg("a"), msg("b")]);
    store.deleteMessages([msg("a").key, msg("a").key]);
    expect(store.listChats()[0]?.unread).toBe(1);
    store.markRead(PN);
    store.deleteMessages([msg("b").key]);
    expect(store.listChats()[0]?.unread).toBe(0);
  });

  it("abre uma conversa vazia", () => {
    expect(store.ensureChat(PN)).toBe(PN);
    expect(store.listChats()[0]).toMatchObject({ id: PN, name: "+5511987654321", preview: null });
  });
});

describe("autoria de edições e exclusões", () => {
  const B = "5511222222222@s.whatsapp.net";
  const inGroup = (participant: string, id = "a") => ({ id, remoteJid: GROUP, fromMe: false, participant });
  const edit = (key: WAMessage["key"], text = "forjado") => ({
    key,
    update: { message: { editedMessage: { message: { conversation: text } } } },
  });
  const revoke = (key: WAMessage["key"]) => ({ key, update: { message: null, messageStubType: WAMessageStubType.REVOKE } });
  const admins = (...participants: string[]) =>
    store.applyGroups([{ id: GROUP, participants: [{ id: PN, admin: null }, ...participants.map((id) => ({ id, admin: "admin" as const }))] }]);
  const text = (jid = GROUP) => store.getMessages(jid)[0]?.text;

  it("recusa a edição de B sobre a mensagem de A no grupo", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    admins(B);
    store.updateMessages([edit(inGroup(B))]);
    expect(store.getMessages(GROUP)[0]).toMatchObject({ text: "texto a", edited: false });
  });

  it("recusa que o contato edite ou apague a mensagem do usuário", () => {
    store.upsertMessages([msg("a", { key: { fromMe: true } })]);
    store.updateMessages([edit(msg("a").key), revoke(msg("a").key)]);
    expect(store.getMessages(PN)[0]).toMatchObject({ text: "texto a", edited: false });
    store.updateMessages([edit({ ...msg("a").key, fromMe: true }, "corrigido")]);
    expect(text(PN)).toBe("corrigido");
  });

  it("aceita a edição do autor que passou de número para LID", () => {
    store.upsertMessages([msg("a", { key: inGroup(LID) })]);
    store.learnMapping(LID, PN);
    store.updateMessages([edit(inGroup(PN), "do autor")]);
    expect(text()).toBe("do autor");
    store.updateMessages([edit({ ...inGroup(LID), participantAlt: PN }, "do autor 2")]);
    expect(text()).toBe("do autor 2");
  });

  it("só aceita exclusão por outra pessoa se ela for administradora", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    admins();
    store.updateMessages([revoke(inGroup(B))]);
    expect(text()).toBe("texto a");
    store.updateParticipants({ id: GROUP, action: "promote", participants: [{ id: B }] });
    store.updateMessages([revoke(inGroup(B))]);
    expect(text()).toBe("[Mensagem apagada]");
  });

  it("deixa de aceitar quem perdeu a administração", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    admins(B);
    store.updateParticipants({ id: GROUP, action: "demote", participants: [{ id: B }] });
    store.updateMessages([revoke(inGroup(B))]);
    expect(text()).toBe("texto a");
  });

  it("reconhece o administrador listado por LID", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    store.applyGroups([{ id: GROUP, participants: [{ id: "42@lid", phoneNumber: B, admin: "superadmin" }] }]);
    store.updateMessages([revoke(inGroup(B))]);
    expect(text()).toBe("[Mensagem apagada]");
  });

  it("decide a exclusão quando a lista de administradores chega depois", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) }), msg("b", { key: inGroup(PN, "b") })]);
    store.updateMessages([revoke(inGroup(B)), revoke(inGroup("5511333333333@s.whatsapp.net", "b"))]);
    expect(text()).toBe("texto a");
    admins(B);
    expect(store.getMessages(GROUP).map((m) => m.text)).toEqual(["[Mensagem apagada]", "texto b"]);
  });

  it("aceita a exclusão feita pelo próprio usuário no grupo", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    store.updateMessages([revoke({ ...inGroup(B), fromMe: true })]);
    expect(text()).toBe("[Mensagem apagada]");
  });

  it("só o autor completa uma mensagem ainda não decifrada", () => {
    store.upsertMessages([msg("a", { key: inGroup(PN), message: undefined, messageStubType: WAMessageStubType.CIPHERTEXT })]);
    store.upsertMessages([msg("a", { key: inGroup(B), message: { conversation: "forjado" } })]);
    store.updateMessages([{ key: inGroup(B), update: { message: { conversation: "forjado" } } }]);
    expect(text()).toBe("[Mensagem ainda não decifrada]");
    store.upsertMessages([msg("a", { key: inGroup(PN) })]);
    expect(text()).toBe("texto a");
  });
});

describe("mensagem agendada", () => {
  const B = "5511222222222@s.whatsapp.net";
  const from = (participant: string, message: WAMessage["message"]) =>
    msg("a", { key: { remoteJid: GROUP, participant }, message });
  const text = () => store.getMessages(GROUP)[0]?.text;

  it("é completada só pelo próprio autor, mesmo que o aviso se repita", () => {
    const scheduled = from(PN, { conditionalRevealMessage: {} });
    store.upsertMessages([scheduled]);
    store.upsertMessages([scheduled]);
    expect(text()).toBe("[Mensagem não suportada]");
    store.upsertMessages([from(B, { conversation: "forjado" })]);
    expect(text()).toBe("[Mensagem não suportada]");
    store.upsertMessages([from(PN, { conversation: "revelada" })]);
    expect(store.getMessages(GROUP)[0]).toMatchObject({ text: "revelada", placeholder: false });
    store.upsertMessages([from(PN, { conversation: "outra" })]);
    expect(text()).toBe("revelada");
    expect(store.listChats()[0]?.unread).toBe(1);
  });
});

describe("nomes escolhidos pelo remetente", () => {
  const name = () => store.listChats()[0]?.name;
  it("esquece o nome de um contato removido da agenda, mas não o do perfil", () => {
    store.upsertMessages([msg("a", { pushName: "Aninha" })]);
    store.upsertContacts([{ id: PN, name: "Ana Souza" }]);
    store.upsertContacts([{ id: PN, notify: "Aninha" }]);
    expect(name()).toBe("Ana Souza");
    store.upsertContacts([{ id: PN, name: undefined, notify: undefined }]);
    expect(name()).toBe("~Aninha · +5511987654321");
  });
  it("esquece o único nome conhecido e atualiza a lista", () => {
    store.ensureChat(PN);
    store.upsertContacts([{ id: PN, name: "Ana Souza" }]);
    vi.runAllTimers();
    events.length = 0;
    store.upsertContacts([{ id: PN, name: undefined }]);
    vi.runAllTimers();
    expect(name()).toBe("+5511987654321");
    expect(events.map((e) => e.type)).toEqual(["chats", "refresh"]);
  });
  it("histórico e grupo sem nome não apagam o nome salvo", () => {
    store.ensureChat(PN);
    store.upsertContacts([{ id: PN, name: "Ana Souza" }]);
    store.applyHistory({ chats: [], contacts: [{ id: PN, name: undefined }], messages: [] });
    expect(name()).toBe("Ana Souza");
    store.applyGroups([{ id: GROUP, subject: "Família" }]);
    store.applyGroups([{ id: GROUP, participants: [] }]);
    store.upsertMessages([msg("g", { key: { remoteJid: GROUP, participant: PN } })]);
    expect(store.listChats().find((c) => c.id === GROUP)?.name).toBe("Família");
  });
  it("mostra o nome salvo sem marca e o do perfil com o número", () => {
    store.upsertMessages([msg("a", { pushName: "Banco" })]);
    expect(name()).toBe("~Banco · +5511987654321");
    store.upsertContacts([{ id: PN, name: "Ana Souza" }]);
    expect(name()).toBe("Ana Souza");
  });
  it("avisa que o número de um LID não é visível", () => {
    store.upsertMessages([msg("a", { key: { remoteJid: LID }, pushName: "Banco" })]);
    expect(name()).toBe("~Banco · número não visível");
  });
  it("remove controles e marcas bidirecionais e limita o tamanho", () => {
    store.upsertMessages([msg("a", { pushName: " A\u202En\u0000a\n\u2066B\u200F " })]);
    expect(name()).toBe("~An a B · +5511987654321");
    store.upsertMessages([msg("b", { pushName: "😀".repeat(500) })]);
    expect(name()).toBe(`~${"😀".repeat(100)} · +5511987654321`);
  });
  it("não trata o nome de usuário do histórico como contato salvo", () => {
    store.applyHistory({ chats: [{ id: PN }], contacts: [{ id: PN, name: "banco", username: "banco" }], messages: [] });
    expect(name()).toBe("~banco · +5511987654321");
  });
});
