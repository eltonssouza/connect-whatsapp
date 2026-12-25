import type { ErrorCode, ErrorResponse } from "@/shared/contract";
import { AppError, isAppError } from "../errors";
import { getRuntime, type Runtime } from "../runtime";
import { checkRequest } from "./guard";
import { readJson } from "./validation";

const NO_STORE = { "Cache-Control": "no-store" };

export function errorResponse(code: ErrorCode): Response {
  const body: ErrorResponse = { error: { code } };
  return Response.json(body, { status: new AppError(code).status, headers: NO_STORE });
}

function toResponse(error: unknown): Response {
  if (isAppError(error)) return errorResponse(error.code);
  getRuntime().logger.error({ error: error instanceof Error ? error.name : typeof error }, "http.unexpected_error");
  return errorResponse("internal");
}

/** Mutação: exige Host local, Origin da própria página e corpo JSON. */
export function mutation<T>(handler: (runtime: Runtime, body: unknown) => Promise<T>) {
  return async (request: Request): Promise<Response> => {
    try {
      const refused = checkRequest(request, { mutation: true });
      if (refused) return errorResponse(refused);
      const result = await handler(getRuntime(), await readJson(request));
      return Response.json(result ?? {}, { headers: NO_STORE });
    } catch (error) {
      return toResponse(error);
    }
  };
}

export function query(handler: (runtime: Runtime, request: Request) => Response | Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    try {
      const refused = checkRequest(request, { mutation: false });
      if (refused) return errorResponse(refused);
      const response = await handler(getRuntime(), request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      return toResponse(error);
    }
  };
}
