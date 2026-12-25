import type {
  ChatMessagesResponse,
  ErrorCode,
  ErrorResponse,
  LinkRequest,
  LogoutResponse,
  SendMessageRequest,
  SendMessageResponse,
  StartChatRequest,
  StartChatResponse,
} from "@/shared/contract";

const MESSAGES: Record<ErrorCode | "offline", string> = {
  forbidden_host: "Abra o aplicativo por http://127.0.0.1 ou http://localhost.",
  forbidden_origin: "O pedido não veio desta página. Recarregue e tente de novo.",
  unsupported_media_type: "Pedido inválido. Recarregue a página.",
  payload_too_large: "O conteúdo enviado é grande demais.",
  invalid_request: "Pedido inválido. Recarregue a página.",
  invalid_phone: "Informe o número com código do país e DDD, por exemplo +55 11 98765-4321.",
  invalid_text: "Escreva uma mensagem de até 4096 caracteres.",
  not_connected: "O WhatsApp não está conectado. Aguarde a reconexão.",
  already_linked: "Já existe uma conta vinculada. Desconecte-a primeiro.",
  no_session: "Não há sessão guardada. Vincule o aparelho de novo.",
  chat_not_found: "Esta conversa não está mais na memória do aplicativo.",
  number_not_found: "Este número não tem WhatsApp. Confira o código do país e o DDD.",
  timeout: "O WhatsApp não respondeu a tempo.",
  busy: "Há envios demais na fila. Aguarde alguns segundos.",
  send_failed: "O WhatsApp recusou o pedido. Tente de novo.",
  internal: "Erro interno. Veja o terminal do aplicativo.",
  offline: "Sem resposta do servidor local. Verifique se ele está em execução.",
};

export class ApiError extends Error {
  readonly code: ErrorCode | "offline";

  constructor(code: ErrorCode | "offline") {
    super(MESSAGES[code] ?? MESSAGES.internal);
    this.name = "ApiError";
    this.code = code;
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError("offline");
  }
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => null)) as ErrorResponse | null;
  throw new ApiError(body?.error?.code ?? "internal");
}

const post = <T>(url: string, body: object = {}) =>
  call<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const api = {
  link: (request: LinkRequest) => post<object>("/api/session/link", request),
  cancelLink: () => post<object>("/api/session/cancel"),
  reconnect: () => post<object>("/api/session/reconnect"),
  logout: () => post<LogoutResponse>("/api/session/logout"),
  messages: (chatId: string) => call<ChatMessagesResponse>(`/api/messages?chatId=${encodeURIComponent(chatId)}`),
  send: (request: SendMessageRequest) => post<SendMessageResponse>("/api/messages", request),
  startChat: (request: StartChatRequest) => post<StartChatResponse>("/api/chats", request),
  markRead: (chatId: string) => post<object>("/api/chats/read", { chatId }),
};

export const errorMessage = (error: unknown): string =>
  error instanceof ApiError ? error.message : MESSAGES.internal;
