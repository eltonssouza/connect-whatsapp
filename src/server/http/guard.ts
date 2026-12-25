import type { ErrorCode } from "@/shared/contract";

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

/**
 * Esta API controla uma conta de WhatsApp e não tem login, então só atende a própria página:
 * Host de loopback barra DNS rebinding; Origin igual e JSON nas mutações barram CSRF.
 * Um GET `no-cors` de outro site não traz Origin, mas o navegador o marca em Sec-Fetch-Site.
 */
export function checkRequest(request: Request, options: { mutation: boolean }): ErrorCode | null {
  const host = request.headers.get("host") ?? "";
  if (!LOOPBACK_HOST.test(host)) return "forbidden_host";

  const origin = request.headers.get("origin");
  if (origin === null ? options.mutation : origin.toLowerCase() !== `http://${host.toLowerCase()}`)
    return "forbidden_origin";

  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return "forbidden_origin";

  if (options.mutation) {
    const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (mediaType !== "application/json") return "unsupported_media_type";
  }
  return null;
}
