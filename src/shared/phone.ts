import { LIMITS } from "./contract";

/** Aceita formato internacional com pontuação comum e devolve só os dígitos, ou null. */
export function parsePhone(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length > 40 || !/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < LIMITS.phoneMinDigits || digits.length > LIMITS.phoneMaxDigits) return null;
  // Códigos de país nunca começam com zero.
  return digits.startsWith("0") ? null : digits;
}
