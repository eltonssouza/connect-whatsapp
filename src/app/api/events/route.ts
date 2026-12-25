import { eventStream } from "@/server/http/event-stream";
import { query } from "@/server/http/route";

export const dynamic = "force-dynamic";

export const GET = query(({ hub, session, store }, request) =>
  eventStream(
    hub,
    () => ({ type: "snapshot", connection: session.snapshot, chats: store.listChats() }),
    request.signal,
  ),
);
