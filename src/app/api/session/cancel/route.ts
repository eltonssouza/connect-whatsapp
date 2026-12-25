import { mutation } from "@/server/http/route";

export const POST = mutation(({ session }) => session.cancelLink());
