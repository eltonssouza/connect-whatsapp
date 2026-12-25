// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "@/components/app";
import type { ChatDTO, ConnectionSnapshot, MessageDTO, ServerEvent } from "@/shared/contract";

const CHAT = "5511987654321@s.whatsapp.net";
const base: ConnectionSnapshot = {
  status: "idle", linked: false, qr: null, pairingCode: null, linkExpiresAt: null, retryAt: null, user: null, reason: null,
};
const chat: ChatDTO = { id: CHAT, name: "Ana", isGroup: false, unread: 2, received: 2, lastActivity: 1_700_000_000_000, preview: "oi" };
const message: MessageDTO = {
  id: "1", fromMe: false, sender: null, text: "<img src=x onerror=alert(1)>", placeholder: false, edited: false, timestamp: 1_700_000_000_000, status: null,
};

class FakeEventSource {
  static last: FakeEventSource;
  static readonly CLOSED = 2;
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor() {
    FakeEventSource.last = this;
  }
}
const push = (event: ServerEvent) => act(() => FakeEventSource.last.onmessage?.({ data: JSON.stringify(event) }));
const snapshot = (connection: Partial<ConnectionSnapshot>, chats: ChatDTO[] = []) =>
  push({ type: "snapshot", connection: { ...base, ...connection }, chats });

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const calls = (url: string) => fetchMock.mock.calls.filter(([target]) => target === url).map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url) =>
    Response.json(url.startsWith("/api/messages?") ? { chatId: CHAT, messages: [message] } : { remoteLogout: true }),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  // O jsdom não implementa diálogos modais.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("gera e mostra o QR, com prazo e cancelamento", async () => {
  render(<App />);
  expect(screen.getByRole("status").textContent).toContain("Carregando");
  snapshot({});
  await userEvent.click(screen.getByRole("button", { name: "Gerar QR code" }));
  expect(calls("/api/session/link")).toEqual([{ method: "qr" }]);
  push({ type: "connection", connection: { ...base, status: "waiting_qr", qr: "conteudo-do-qr", linkExpiresAt: Date.now() + 90_000 } });
  expect(screen.getByRole("img", { name: /QR code/ })).toBeTruthy();
  expect(screen.getByRole("timer").textContent).toMatch(/1:(30|29)/);
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(calls("/api/session/cancel")).toHaveLength(1);
});

it("troca de aba pelo teclado, valida o número e mostra o código", async () => {
  render(<App />);
  snapshot({});
  screen.getByRole("tab", { name: "QR code" }).focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Código no celular" }));
  await userEvent.type(screen.getByLabelText("Número deste WhatsApp"), "123{Enter}");
  expect(screen.getByRole("alert").textContent).toContain("código do país");
  await userEvent.clear(screen.getByLabelText("Número deste WhatsApp"));
  await userEvent.type(screen.getByLabelText("Número deste WhatsApp"), "+55 11 98765-4321{Enter}");
  expect(calls("/api/session/link")).toEqual([{ method: "code", phone: "5511987654321" }]);
  push({ type: "connection", connection: { ...base, status: "waiting_code", pairingCode: "ABCD1234", linkExpiresAt: Date.now() + 1_000 } });
  expect(screen.getByText("ABCD-1234")).toBeTruthy();
});

it("explica o vínculo expirado e permite tentar de novo", () => {
  render(<App />);
  snapshot({ status: "error", reason: "link_expired" });
  expect(screen.getByRole("alert").textContent).toContain("O tempo para vincular acabou");
  expect(screen.getByRole("button", { name: "Gerar QR code" })).toBeTruthy();
});

it("abre a conversa, mostra texto sem interpretar HTML e envia com Enter", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true }, [chat]);
  await userEvent.click(screen.getByRole("button", { name: /Ana/ }));
  expect(await screen.findByText(message.text)).toBeTruthy();
  expect(document.querySelector(".messages img")).toBeNull();
  await waitFor(() => expect(calls("/api/chats/read")).toEqual([{ chatId: CHAT }]));

  const composer = screen.getByLabelText<HTMLTextAreaElement>("Mensagem para Ana");
  await userEvent.type(composer, "linha 1{Shift>}{Enter}{/Shift}linha 2{Enter}");
  expect(calls("/api/messages")).toEqual([{ chatId: CHAT, text: "linha 1\nlinha 2" }]);
  await waitFor(() => expect(composer.value).toBe(""));

  push({ type: "message", chatId: CHAT, message: { ...message, id: "2", fromMe: true, text: "resposta", status: "delivered" } });
  const own = screen.getByText("resposta").closest("li")!;
  expect(within(own).getByText(/Entregue/)).toBeTruthy();
});

it("mantém o rascunho quando o envio falha", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true }, [chat]);
  await userEvent.click(screen.getByRole("button", { name: /Ana/ }));
  await screen.findByText(message.text);
  fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "timeout" } }, { status: 504 }));
  const composer = screen.getByLabelText<HTMLTextAreaElement>("Mensagem para Ana");
  await userEvent.type(composer, "oi{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain("pode ter sido enviada");
  expect(composer.value).toBe("oi");
});

it("só desconecta depois da confirmação", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true });
  await userEvent.click(screen.getByRole("button", { name: "Desconectar" }));
  expect(calls("/api/session/logout")).toHaveLength(0);
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Desconectar" }));
  expect(calls("/api/session/logout")).toHaveLength(1);
});

it("bloqueia envio e avisa durante uma reconexão ou queda do servidor", async () => {
  render(<App />);
  snapshot({ status: "replaced", linked: true }, [chat]);
  expect(screen.getByRole("button", { name: "Usar aqui" })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Nova conversa" }).disabled).toBe(true);
  act(() => FakeEventSource.last.onerror?.());
  expect(screen.getByRole("alert").textContent).toContain("servidor local");
});

it("zera de novo o contador quando chegam mensagens na conversa aberta, sem insistir na falha", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true }, [{ ...chat, unread: 0 }]);
  await userEvent.click(screen.getByRole("button", { name: /Ana/ }));
  expect(calls("/api/chats/read")).toHaveLength(0);
  fetchMock.mockImplementation(async () => Response.json({ error: { code: "internal" } }, { status: 500 }));
  push({ type: "chats", chats: [{ ...chat, unread: 1 }] });
  push({ type: "chats", chats: [{ ...chat, unread: 1, preview: "nova lista" }] });
  await waitFor(() => expect(calls("/api/chats/read")).toHaveLength(1));
  push({ type: "chats", chats: [{ ...chat, unread: 2 }] });
  await waitFor(() => expect(calls("/api/chats/read")).toHaveLength(2));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(calls("/api/chats/read")).toHaveLength(2);
});

it("zera o contador quando outra mensagem chega no mesmo lote da leitura", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true }, [{ ...chat, unread: 1, received: 1 }]);
  await userEvent.click(screen.getByRole("button", { name: /Ana/ }));
  await waitFor(() => expect(calls("/api/chats/read")).toHaveLength(1));
  fetchMock.mockImplementation(async () => Response.json({ error: { code: "internal" } }, { status: 500 }));
  push({ type: "chats", chats: [{ ...chat, unread: 1, received: 2 }] });
  await waitFor(() => expect(calls("/api/chats/read")).toHaveLength(2));
  push({ type: "chats", chats: [{ ...chat, unread: 1, received: 2, preview: "nova lista" }] });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(calls("/api/chats/read")).toHaveLength(2);
});

it("devolve o foco ao botão que abriu o diálogo", async () => {
  render(<App />);
  snapshot({ status: "connected", linked: true });
  const opener = screen.getByRole("button", { name: "Nova conversa" });
  await userEvent.click(opener);
  screen.getByLabelText("Número com código do país e DDD").focus();
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(document.activeElement).toBe(opener);
});

it("mantém o rascunho e o foco quando a conversa passa de LID para número", async () => {
  const LID = "998877@lid";
  fetchMock.mockImplementation(async (url) =>
    Response.json({ chatId: decodeURIComponent(url.split("chatId=")[1] ?? ""), messages: [message] }),
  );
  render(<App />);
  snapshot({ status: "connected", linked: true }, [{ ...chat, id: LID }]);
  await userEvent.click(screen.getByRole("button", { name: /Ana/ }));
  await userEvent.type(screen.getByLabelText("Mensagem para Ana"), "rascunho");
  push({ type: "moved", from: LID, to: CHAT });
  push({ type: "chats", chats: [chat] });
  await screen.findByText(message.text);
  const composer = screen.getByLabelText<HTMLTextAreaElement>("Mensagem para Ana");
  expect(composer.value).toBe("rascunho");
  expect(document.activeElement).toBe(composer);
});
