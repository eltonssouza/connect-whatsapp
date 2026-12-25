import { AppError } from "@/server/errors";
import { mutation, query } from "@/server/http/route";
import { parseChatId, parseSendMessage } from "@/server/http/validation";
import type { ChatMessagesResponse } from "@/shared/contract";

export const dynamic = "force-dynamic";

export const GET = query(({ store }, request) => {
  const chatId = store.resolveChat(parseChatId(new URL(request.url).searchParams.get("chatId")));
  if (!chatId) throw new AppError("chat_not_found");
  const body: ChatMessagesResponse = { chatId, messages: store.getMessages(chatId) };
  return Response.json(body);
});

export const POST = mutation(({ session }, body) => {
  const { chatId, text } = parseSendMessage(body);
  return session.sendText(chatId, text);
});
