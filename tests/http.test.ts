import { describe, expect, it } from "vitest";
import { checkRequest } from "@/server/http/guard";
import {
  parseChatId,
  parseLinkRequest,
  parseSendMessage,
  parseStartChat,
  readJson,
} from "@/server/http/validation";
import { LIMITS } from "@/shared/contract";

function request(headers: Record<string, string>, body?: string) {
  return new Request("http://127.0.0.1:3000/api/x", { method: body === undefined ? "GET" : "POST", headers, body });
}
const json = { "content-type": "application/json" };

describe("checkRequest", () => {
  it.each(["127.0.0.1:3000", "localhost:3000", "[::1]:3000", "LOCALHOST"])("aceita leitura com Host %s", (host) =>
    expect(checkRequest(request({ host }), { mutation: false })).toBeNull(),
  );
  it.each(["evil.example", "127.0.0.1.evil.example:3000", "localhost.evil.example", "evil@localhost", "192.168.0.2:3000", ""])(
    "recusa Host %j",
    (host) => expect(checkRequest(request({ host }), { mutation: false })).toBe("forbidden_host"),
  );
  it("recusa quando não há Host", () =>
    expect(checkRequest(request({}), { mutation: false })).toBe("forbidden_host"));

  const host = "127.0.0.1:3000";
  it("aceita mutação same-origin em JSON", () =>
    expect(
      checkRequest(request({ host, origin: "http://127.0.0.1:3000", "content-type": "application/json; charset=utf-8" }, "{}"), { mutation: true }),
    ).toBeNull());
  it.each([undefined, "null", "https://evil.example", "http://127.0.0.1:4000", "http://localhost:3000"])(
    "recusa mutação com Origin %s",
    (origin) =>
      expect(checkRequest(request({ host, ...json, ...(origin ? { origin } : {}) }, "{}"), { mutation: true })).toBe("forbidden_origin"),
  );
  it("recusa leitura com Origin estrangeiro", () =>
    expect(checkRequest(request({ host, origin: "https://evil.example" }), { mutation: false })).toBe("forbidden_origin"));
  it.each(["cross-site", "same-site"])("recusa leitura sem Origin com Sec-Fetch-Site %s", (site) =>
    expect(checkRequest(request({ host, "sec-fetch-site": site }), { mutation: false })).toBe("forbidden_origin"),
  );
  it.each(["same-origin", "none"])("aceita leitura com Sec-Fetch-Site %s", (site) =>
    expect(checkRequest(request({ host, "sec-fetch-site": site }), { mutation: false })).toBeNull(),
  );
  it.each(["text/plain", "application/x-www-form-urlencoded", "application/jsonp"])("recusa mutação com Content-Type %s", (type) =>
    expect(checkRequest(request({ host, origin: "http://127.0.0.1:3000", "content-type": type }, "{}"), { mutation: true })).toBe("unsupported_media_type"),
  );
});

describe("validação de entrada", () => {
  it("recusa JSON inválido e corpo grande demais", async () => {
    await expect(readJson(request(json, "{"))).rejects.toMatchObject({ code: "invalid_request" });
    await expect(readJson(request(json, JSON.stringify("a".repeat(100_000))))).rejects.toMatchObject({ code: "payload_too_large" });
    await expect(readJson(request(json, '{"a":"é"}'))).resolves.toEqual({ a: "é" });
  });

  it("normaliza telefones internacionais", () => {
    expect(parseStartChat({ phone: "+55 (11) 98765-4321" })).toBe("5511987654321");
    expect(parseLinkRequest({ method: "code", phone: "5511987654321" })).toEqual({ method: "code", phone: "5511987654321" });
    expect(parseLinkRequest({ method: "qr" })).toEqual({ method: "qr" });
  });
  it.each(["", "1234567", "0".repeat(10), "1".repeat(16), "55abc11999", "5511@s.whatsapp.net", 5511987654321, null])(
    "recusa telefone %j",
    (phone) => expect(() => parseStartChat({ phone })).toThrow("invalid_phone"),
  );
  it.each([null, [], "qr", {}, { method: "sms" }])("recusa pedido de vínculo %j", (body) =>
    expect(() => parseLinkRequest(body)).toThrow("invalid_request"),
  );

  it("valida texto e conversa ao enviar", () => {
    const chatId = "5511987654321@s.whatsapp.net";
    expect(parseSendMessage({ chatId, text: " oi\n" })).toEqual({ chatId, text: " oi\n" });
    expect(parseSendMessage({ chatId, text: "a".repeat(LIMITS.textLength) }).text).toHaveLength(LIMITS.textLength);
    for (const text of ["", "  \n", "a".repeat(LIMITS.textLength + 1), 1, undefined])
      expect(() => parseSendMessage({ chatId, text })).toThrow("invalid_text");
  });
  it("aceita só JIDs de pessoas e grupos", () => {
    for (const id of ["1203630@g.us", "5511-1600@g.us", "123@lid", "5511@s.whatsapp.net"]) expect(parseChatId(id)).toBe(id);
    for (const id of ["status@broadcast", "1@newsletter", "../x@g.us", "5511", "", null, "1:2@lid", `${"1".repeat(80)}@lid`])
      expect(() => parseChatId(id)).toThrow("invalid_request");
  });
});
