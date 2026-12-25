import { mutation } from "@/server/http/route";
import { parseLinkRequest } from "@/server/http/validation";

export const POST = mutation(({ session }, body) => session.link(parseLinkRequest(body)));
