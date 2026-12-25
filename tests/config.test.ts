import path from "node:path";
import { expect, it } from "vitest";
import { readConfig } from "@/server/config";

const directory = (value?: string) => readConfig({ WHATSAPP_DATA_DIR: value }).sessionDirectory;

it.each(["public", "public/dados", ".next", "./.next/cache/x", path.resolve("public")])("recusa guardar a sessão em %s", (value) =>
  expect(() => directory(value)).toThrow("WHATSAPP_DATA_DIR"),
);

it.each([undefined, ".data", "publico", "../public", "..public"])("aceita %s", (value) =>
  expect(directory(value)).toBe(path.resolve(value ?? ".data", "whatsapp-session")),
);
