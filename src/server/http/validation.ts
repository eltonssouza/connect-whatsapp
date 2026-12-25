import { AppError } from "@/server/errors";
import { LIMITS, type LinkRequest, type SendMessageRequest } from "@/shared/contract";
import { parsePhone } from "@/shared/phone";

const MAX_BODY_BYTES = 32 * 1024;
const CHAT_ID = /^(?:\d{1,20}@(?:s\.whatsapp\.net|lid|hosted|hosted\.lid)|\d{1,40}(?:-\d{1,20})?@g\.us)$/;

export async function readJson(request: Request): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    // Conta os bytes lidos: Content-Length pode faltar ou mentir.
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) throw new AppError("payload_too_large");
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError("invalid_request");
  }
}

function asRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new AppError("invalid_request");
  return body as Record<string, unknown>;
}

function requirePhone(value: unknown): string {
  const phone = typeof value === "string" ? parsePhone(value) : null;
  if (!phone) throw new AppError("invalid_phone");
  return phone;
}

export function parseLinkRequest(body: unknown): LinkRequest {
  const { method, phone } = asRecord(body);
  if (method === "qr") return { method };
  if (method === "code") return { method, phone: requirePhone(phone) };
  throw new AppError("invalid_request");
}

export function parseStartChat(body: unknown): string {
  return requirePhone(asRecord(body).phone);
}

export function parseChatId(value: unknown): string {
  if (typeof value !== "string" || !CHAT_ID.test(value)) throw new AppError("invalid_request");
  return value;
}

export function parseSendMessage(body: unknown): SendMessageRequest {
  const { chatId, text } = asRecord(body);
  if (typeof text !== "string" || !text.trim() || text.length > LIMITS.textLength) throw new AppError("invalid_text");
  return { chatId: parseChatId(chatId), text };
}
