import type { ErrorCode } from "@/shared/contract";

const HTTP_STATUS: Record<ErrorCode, number> = {
  forbidden_host: 403,
  forbidden_origin: 403,
  unsupported_media_type: 415,
  payload_too_large: 413,
  invalid_request: 400,
  invalid_phone: 400,
  invalid_text: 400,
  not_connected: 409,
  already_linked: 409,
  no_session: 409,
  chat_not_found: 404,
  number_not_found: 404,
  timeout: 504,
  busy: 429,
  send_failed: 502,
  internal: 500,
};

/** Erro esperado, com código seguro para mostrar ao cliente. */
export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.name = "AppError";
    this.code = code;
  }

  get status(): number {
    return HTTP_STATUS[this.code];
  }
}

/**
 * Reconhece pelo nome e código, não por `instanceof`: no build de produção, `instrumentation.ts`
 * e cada rota têm sua própria cópia desta classe.
 */
export function isAppError(error: unknown): error is AppError {
  return (
    error instanceof Error &&
    error.name === "AppError" &&
    Object.hasOwn(HTTP_STATUS, (error as { code?: PropertyKey }).code ?? "")
  );
}
