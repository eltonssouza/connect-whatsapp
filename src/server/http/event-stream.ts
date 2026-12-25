import type { ServerEvent } from "@/shared/contract";
import { AppError } from "../errors";
import type { EventHub } from "../event-hub";

export const HEARTBEAT_MS = 20_000;
/** Bytes acumulados por um navegador que parou de ler; ao passar disso ele reconecta. */
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024;
const MAX_SUBSCRIBERS = 10;

/** SSE: estado completo ao conectar, depois só mudanças. */
export function eventStream(hub: EventHub, snapshot: () => ServerEvent, signal: AbortSignal): Response {
  if (hub.size >= MAX_SUBSCRIBERS) throw new AppError("busy");
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const write = (text: string) => {
          const chunk = encoder.encode(text);
          if (chunk.byteLength - (controller.desiredSize ?? 0) > MAX_BACKLOG_BYTES) stop();
          else controller.enqueue(chunk);
        };
        const send = (event: ServerEvent) => write(`data: ${JSON.stringify(event)}\n\n`);
        const unsubscribe = hub.subscribe(send);
        const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
        let stopped = false;
        stop = () => {
          if (stopped) return;
          stopped = true;
          unsubscribe();
          clearInterval(heartbeat);
          signal.removeEventListener("abort", stop);
          try {
            controller.close();
          } catch {
            // O navegador já cancelou o stream.
          }
        };
        signal.addEventListener("abort", stop);
        if (signal.aborted) stop();
        else send(snapshot());
      },
      cancel: () => stop(),
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
  );
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" },
  });
}
