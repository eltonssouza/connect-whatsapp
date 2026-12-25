import { mutation } from "@/server/http/route";
import { parseStartChat } from "@/server/http/validation";
import type { StartChatResponse } from "@/shared/contract";

export const POST = mutation(
  async ({ session }, body): Promise<StartChatResponse> => ({ chatId: await session.startChat(parseStartChat(body)) }),
);
