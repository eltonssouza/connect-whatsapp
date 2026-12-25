import { describe, expect, it } from "vitest";
import { type AppAction, INITIAL_STATE, reduce } from "@/client/state";
import { type ConnectionSnapshot, LIMITS, type MessageDTO } from "@/shared/contract";

const connection = (over: Partial<ConnectionSnapshot> = {}): ConnectionSnapshot => ({
  status: "connected", linked: true, qr: null, pairingCode: null, linkExpiresAt: null, retryAt: null, user: null, reason: null, ...over,
});
const message = (id: string, over: Partial<MessageDTO> = {}): MessageDTO => ({
  id, fromMe: false, sender: null, text: id, placeholder: false, edited: false, timestamp: Number(id), status: null, ...over,
});
const run = (...actions: AppAction[]) => actions.reduce(reduce, INITIAL_STATE);
const snapshot: AppAction = { type: "event", event: { type: "snapshot", connection: connection(), chats: [] } };
const live = (m: MessageDTO, chatId = "a"): AppAction => ({ type: "event", event: { type: "message", chatId, message: m } });
const loaded = (messages: MessageDTO[], chatId = "a"): AppAction => ({ type: "loaded", requested: "a", response: { chatId, messages } });

describe("reduce", () => {
  it("não perde mensagens que chegam durante a carga", () => {
    const state = run(snapshot, { type: "open", chatId: "a" }, { type: "loading", chatId: "a" }, live(message("3")), live(message("9"), "b"), loaded([message("1"), message("2")]));
    expect(state.thread?.messages.map((m) => m.id)).toEqual(["1", "2", "3"]);
  });
  it("uma recarga remove o que o servidor não tem mais", () => {
    const state = run(snapshot, { type: "open", chatId: "a" }, live(message("1")), { type: "loading", chatId: "a" }, loaded([message("2")]));
    expect(state.thread?.messages.map((m) => m.id)).toEqual(["2"]);
  });
  it("substitui a mensagem quando o status muda", () => {
    const state = run(snapshot, { type: "open", chatId: "a" }, loaded([message("1", { status: "sent" })]), live(message("1", { status: "read" })));
    expect(state.thread?.messages).toEqual([message("1", { status: "read" })]);
  });
  it("segue a conversa para o endereço canônico e pede recarga em refresh", () => {
    const state = run(snapshot, { type: "open", chatId: "a" }, loaded([], "b"), { type: "event", event: { type: "refresh" } });
    expect(state.thread?.chatId).toBe("b");
    expect(state.revision).toBe(3);
  });
  it("ignora a resposta de uma conversa que não está mais aberta", () => {
    const state = run(snapshot, { type: "open", chatId: "b" }, loaded([message("1")]));
    expect(state.thread).toMatchObject({ chatId: "b", messages: [] });
  });
  it("fecha a conversa quando a sessão acaba", () => {
    const state = run(snapshot, { type: "open", chatId: "a" }, { type: "event", event: { type: "connection", connection: connection({ status: "logged_out", linked: false }) } });
    expect(state.thread).toBeNull();
  });
  it("limita as mensagens ao vivo, sem ids repetidos", () => {
    const many = Array.from({ length: LIMITS.messagesPerChat + 50 }, (_, i) => live(message(String(i + 1))));
    const state = run(snapshot, { type: "open", chatId: "a" }, ...many, live(message("350", { text: "nova" })));
    expect(state.thread?.live).toHaveLength(LIMITS.messagesPerChat);
    expect(new Set(state.thread?.live.map((m) => m.id)).size).toBe(LIMITS.messagesPerChat);
    expect(state.thread?.live.at(-1)?.text).toBe("nova");
  });
  it("leva o rascunho e a conversa aberta para o novo endereço", () => {
    const moved: AppAction = { type: "event", event: { type: "moved", from: "a", to: "b" } };
    const draft = (chatId: string, text: string): AppAction => ({ type: "draft", chatId, text });
    let state = run(snapshot, { type: "open", chatId: "a" }, draft("a", "oi"), moved);
    expect(state).toMatchObject({ drafts: { b: "oi" }, thread: { chatId: "b", openedAs: "a" } });
    // Um envio iniciado antes da mudança ainda limpa o rascunho pelo endereço antigo.
    state = reduce(state, draft("a", ""));
    expect(state.drafts).toEqual({});
    expect(run(snapshot, { type: "open", chatId: "a" }, draft("a", "oi"), loaded([], "b")).drafts).toEqual({ b: "oi" });
    expect(run(snapshot, draft("a", "oi"), draft("b", "olá"), moved).drafts).toEqual({ b: "olá\noi" });
  });
});
