import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const dataDirectory = mkdtempSync(path.join(tmpdir(), "connect-whatsapp-routes-"));
const HOST = "127.0.0.1:3000";
const CHAT = "5511987654321@s.whatsapp.net";
type Handler = (request: Request) => Promise<Response>;
const handlers: Record<string, Handler> = {};

beforeAll(async () => {
  vi.stubEnv("WHATSAPP_DATA_DIR", dataDirectory);
  vi.stubEnv("LOG_LEVEL", "silent");
  handlers.events = (await import("@/app/api/events/route")).GET;
  handlers.read = (await import("@/app/api/messages/route")).GET;
  handlers.send = (await import("@/app/api/messages/route")).POST;
  handlers.chats = (await import("@/app/api/chats/route")).POST;
  handlers.markRead = (await import("@/app/api/chats/read/route")).POST;
  handlers.link = (await import("@/app/api/session/link/route")).POST;
  handlers.cancel = (await import("@/app/api/session/cancel/route")).POST;
  handlers.reconnect = (await import("@/app/api/session/reconnect/route")).POST;
  handlers.logout = (await import("@/app/api/session/logout/route")).POST;
});
afterAll(() => rm(dataDirectory, { recursive: true, force: true }));

const get = (name: string, search = "", headers: Record<string, string> = {}) =>
  handlers[name]!(new Request(`http://${HOST}/api/x${search}`, { headers: { host: HOST, ...headers } }));
const post = (name: string, body: unknown, headers: Record<string, string> = {}) =>
  handlers[name]!(
    new Request(`http://${HOST}/api/x`, {
      method: "POST",
      headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
const code = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

describe("proteção em todas as rotas", () => {
  it.each(["events", "read"])("GET %s recusa Host estrangeiro", async (name) => {
    const response = await get(name, "", { host: "evil.example" });
    expect(response.status).toBe(403);
    expect(await code(response)).toBe("forbidden_host");
  });
  it.each(["send", "chats", "markRead", "link", "cancel", "reconnect", "logout"])(
    "POST %s recusa Host e Origin estrangeiros",
    async (name) => {
      expect(await code(await post(name, {}, { host: "evil.example" }))).toBe("forbidden_host");
      expect(await code(await post(name, {}, { origin: "https://evil.example" }))).toBe("forbidden_origin");
      expect(await code(await post(name, {}, { "content-type": "text/plain" }))).toBe("unsupported_media_type");
    },
  );
});

describe("respostas", () => {
  it("valida entrada e estado com códigos genéricos", async () => {
    expect(await code(await get("read", "?chatId=x"))).toBe("invalid_request");
    expect((await get("read", `?chatId=${CHAT}`)).status).toBe(404);
    expect(await code(await post("send", { chatId: CHAT, text: "" }))).toBe("invalid_text");
    expect(await code(await post("send", { chatId: CHAT, text: "oi" }))).toBe("not_connected");
    expect(await code(await post("chats", { phone: "abc" }))).toBe("invalid_phone");
    expect(await code(await post("markRead", null))).toBe("invalid_request");
    expect(await code(await post("reconnect", {}))).toBe("no_session");
    expect((await post("cancel", {})).status).toBe(200);
  });
  it("abre o SSE com o estado atual", async () => {
    const response = await get("events");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const text = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(text.slice(6))).toMatchObject({ type: "snapshot", connection: { status: "idle" }, chats: [] });
    await reader.cancel();
  });
  it("reconhece o erro criado por outra cópia do módulo, como no build de produção", async () => {
    const { mutation } = await import("@/server/http/route");
    vi.resetModules();
    const { AppError } = await import("@/server/errors");
    const request = () =>
      new Request(`http://${HOST}/api/x`, {
        method: "POST",
        headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" },
        body: "{}",
      });
    const failing = (error: Error) => mutation(async () => Promise.reject(error))(request());
    const response = await failing(new AppError("no_session"));
    expect(response.status).toBe(409);
    expect(await code(response)).toBe("no_session");
    const forged = Object.assign(new Error("x"), { name: "AppError", code: "toString" });
    expect(await code(await failing(forged))).toBe("internal");
    expect(await code(await failing(Object.assign(new Error("x"), { code: "no_session" })))).toBe("internal");
  });
  it("limita a 10 os navegadores conectados ao SSE", async () => {
    const open = await Promise.all(Array.from({ length: 10 }, () => get("events")));
    expect(open.map((response) => response.status)).toEqual(Array(10).fill(200));
    const refused = await get("events");
    expect(refused.status).toBe(429);
    expect(await code(refused)).toBe("busy");
    await Promise.all(open.map((response) => response.body!.cancel()));
    const again = await get("events");
    expect(again.status).toBe(200);
    await again.body!.cancel();
  });
});
