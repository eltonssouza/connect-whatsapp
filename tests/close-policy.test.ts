import { DisconnectReason } from "baileys";
import { describe, expect, it } from "vitest";
import { BACKOFF, backoffDelay, classifyClose, closeCode } from "@/server/whatsapp/close-policy";

describe("classifyClose", () => {
  it.each([
    [DisconnectReason.restartRequired, "restart"],
    [DisconnectReason.loggedOut, "logged_out"],
    [DisconnectReason.connectionReplaced, "replaced"],
    [DisconnectReason.forbidden, "forbidden"],
    [DisconnectReason.multideviceMismatch, "forbidden"],
    [DisconnectReason.badSession, "retry"],
    [DisconnectReason.connectionLost, "retry"],
    [405, "retry"],
    [undefined, "retry"],
  ])("código %s vira %s", (code, action) => expect(classifyClose(code)).toBe(action));

  it("extrai o código de erros Boom e ignora outros formatos", () => {
    expect(closeCode({ output: { statusCode: 515 } })).toBe(515);
    expect(closeCode(new Error("x"))).toBeUndefined();
    expect(closeCode(undefined)).toBeUndefined();
  });
});

describe("backoffDelay", () => {
  const middle = () => 0.5;
  it("cresce de forma exponencial até o teto", () => {
    expect(backoffDelay(0, middle)).toBe(BACKOFF.baseMs);
    expect(backoffDelay(1, middle)).toBe(BACKOFF.baseMs * 2);
    expect(backoffDelay(50, middle)).toBe(BACKOFF.maxMs);
    expect(BACKOFF.maxMs).toBeGreaterThan(BACKOFF.baseMs);
  });
  it("aplica jitter e nunca passa do teto", () => {
    expect(backoffDelay(2, () => 0)).toBeLessThan(backoffDelay(2, () => 1));
    expect(backoffDelay(50, () => 1)).toBeLessThanOrEqual(BACKOFF.maxMs);
    expect(backoffDelay(0, () => 0)).toBeGreaterThan(0);
  });
});
