import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventHub } from "@/server/event-hub";
import { eventStream, HEARTBEAT_MS } from "@/server/http/event-stream";
import type { ServerEvent } from "@/shared/contract";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const snapshot = { type: "chats", chats: [] } satisfies ServerEvent;
const decode = (chunk: { value?: Uint8Array }) => new TextDecoder().decode(chunk.value);

it("envia o estado ao conectar, depois eventos e heartbeat, e limpa ao abortar", async () => {
  const hub = new EventHub();
  const abort = new AbortController();
  const reader = eventStream(hub, () => snapshot, abort.signal).body!.getReader();
  expect(decode(await reader.read())).toBe(`data: ${JSON.stringify(snapshot)}\n\n`);
  hub.emit({ type: "refresh" });
  expect(decode(await reader.read())).toBe('data: {"type":"refresh"}\n\n');
  vi.advanceTimersByTime(HEARTBEAT_MS);
  expect(decode(await reader.read())).toBe(": ping\n\n");
  expect(hub.size).toBe(1);
  abort.abort();
  expect(hub.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect((await reader.read()).done).toBe(true);
});

it("limpa quando o leitor cancela ou para de ler", async () => {
  const hub = new EventHub();
  await eventStream(hub, () => snapshot, new AbortController().signal).body!.cancel();
  expect(hub.size).toBe(0);
  eventStream(hub, () => snapshot, new AbortController().signal);
  const heavy = { type: "message", chatId: "a", message: { text: "é".repeat(64 * 1024) } } as ServerEvent;
  for (let i = 0; i < 20; i++) hub.emit(heavy);
  expect(hub.size).toBe(1);
  for (let i = 0; i < 20; i++) hub.emit(heavy);
  expect(hub.size).toBe(0);
});
