const MAX_TEXT_BYTES = 64 * 1024;
const MAX_NAME_LENGTH = 100;
const TRUNCATION_NOTE = "\n[Texto cortado: passou de 64 KiB]";

/** Marcas que mudam a direção do texto ou não aparecem: servem para disfarçar nomes e extensões. */
const DECEPTIVE = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Limita o texto de terceiros guardado em memória, com aviso visível. */
export function limitText(text: string): string {
  if (Buffer.byteLength(text) <= MAX_TEXT_BYTES) return text;
  const bytes = Buffer.from(text);
  let end = MAX_TEXT_BYTES;
  // Não corta no meio de um caractere UTF-8.
  while ((bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.toString("utf8", 0, end) + TRUNCATION_NOTE;
}

export const isTruncated = (text: string): boolean => text.endsWith(TRUNCATION_NOTE);

/** Nome em uma linha, sem controles nem marcas bidirecionais. */
export function cleanName(name: string | null | undefined, maxLength = MAX_NAME_LENGTH): string {
  const clean = (name ?? "")
    .slice(0, 10_000)
    .replace(DECEPTIVE, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  const characters = Array.from(clean);
  return characters.length > maxLength ? characters.slice(0, maxLength).join("") : clean;
}
