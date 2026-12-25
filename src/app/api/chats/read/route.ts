import { mutation } from "@/server/http/route";
import { parseChatId } from "@/server/http/validation";

/** Zera o contador local; não envia confirmação de leitura ao WhatsApp. */
export const POST = mutation(async ({ store }, body) => {
  store.markRead(parseChatId((body as { chatId?: unknown } | null)?.chatId));
});
