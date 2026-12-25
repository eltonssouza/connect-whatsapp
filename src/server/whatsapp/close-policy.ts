import { DisconnectReason } from "baileys";

export type CloseAction = "restart" | "logged_out" | "replaced" | "forbidden" | "retry";

export const BACKOFF = { baseMs: 2_000, maxMs: 60_000, jitter: 0.25 } as const;

export function classifyClose(code: number | undefined): CloseAction {
  switch (code) {
    case DisconnectReason.restartRequired:
      return "restart";
    case DisconnectReason.loggedOut:
      return "logged_out";
    case DisconnectReason.connectionReplaced:
      return "replaced";
    case DisconnectReason.forbidden:
    case DisconnectReason.multideviceMismatch:
      return "forbidden";
    default:
      return "retry";
  }
}

/** Exponencial com teto e jitter de ±25%, para não reconectar em rajada. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** attempt);
  const factor = 1 - BACKOFF.jitter + 2 * BACKOFF.jitter * random();
  return Math.min(BACKOFF.maxMs, Math.round(base * factor));
}

/** O Baileys encerra com erros Boom, que guardam o código em `output.statusCode`. */
export function closeCode(error: unknown): number | undefined {
  const code = (error as { output?: { statusCode?: unknown } } | undefined)?.output?.statusCode;
  return typeof code === "number" ? code : undefined;
}
