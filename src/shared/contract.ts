/** Contrato entre o servidor e a interface. Não depende de tipos do Baileys. */

export const LIMITS = {
  chats: 200,
  messagesPerChat: 300,
  textLength: 4096,
  phoneMinDigits: 8,
  phoneMaxDigits: 15,
} as const;

export type LinkMethod = "qr" | "code";

export type ConnectionStatus =
  | "idle"
  | "connecting"
  | "waiting_qr"
  | "waiting_code"
  | "connected"
  | "reconnecting"
  | "replaced"
  | "logged_out"
  | "error";

export type ConnectionReason =
  | "link_expired"
  | "link_failed"
  | "pairing_code_failed"
  | "forbidden"
  | "storage_failed";

export interface ConnectionSnapshot {
  status: ConnectionStatus;
  /** Existe uma sessão vinculada guardada neste computador. */
  linked: boolean;
  /** Texto do QR code, renderizado localmente pela interface. */
  qr: string | null;
  pairingCode: string | null;
  /** Fim da tentativa de vínculo em andamento (epoch em ms). */
  linkExpiresAt: number | null;
  /** Próxima tentativa de reconexão (epoch em ms). */
  retryAt: number | null;
  user: { name: string | null; phone: string | null } | null;
  reason: ConnectionReason | null;
}

export type MessageStatus = "pending" | "sent" | "delivered" | "read" | "error";

export interface MessageDTO {
  id: string;
  fromMe: boolean;
  /** Nome de quem enviou; só em grupos e para mensagens recebidas. */
  sender: string | null;
  text: string;
  /** Mídia, apagada ou indecifrável: o texto é um rótulo, não o conteúdo. */
  placeholder: boolean;
  edited: boolean;
  timestamp: number;
  status: MessageStatus | null;
}

export interface ChatDTO {
  id: string;
  name: string;
  isGroup: boolean;
  unread: number;
  /** Cresce a cada mensagem nova recebida, mesmo quando `unread` volta ao mesmo valor. */
  received: number;
  lastActivity: number;
  preview: string | null;
}

export type ServerEvent =
  | { type: "snapshot"; connection: ConnectionSnapshot; chats: ChatDTO[] }
  | { type: "connection"; connection: ConnectionSnapshot }
  | { type: "chats"; chats: ChatDTO[] }
  | { type: "message"; chatId: string; message: MessageDTO }
  /** A conversa passou de LID para número de telefone. */
  | { type: "moved"; from: string; to: string }
  /** Histórico ou identidades mudaram em bloco: recarregue a conversa aberta. */
  | { type: "refresh" };

export type LinkRequest = { method: "qr" } | { method: "code"; phone: string };
export type ChatMessagesResponse = { chatId: string; messages: MessageDTO[] };
export type SendMessageRequest = { chatId: string; text: string };
export type SendMessageResponse = { chatId: string; message: MessageDTO };
export type StartChatRequest = { phone: string };
export type StartChatResponse = { chatId: string };
export type LogoutResponse = { remoteLogout: boolean };

export type ErrorCode =
  | "forbidden_host"
  | "forbidden_origin"
  | "unsupported_media_type"
  | "payload_too_large"
  | "invalid_request"
  | "invalid_phone"
  | "invalid_text"
  | "not_connected"
  | "already_linked"
  | "no_session"
  | "chat_not_found"
  | "number_not_found"
  | "timeout"
  | "busy"
  | "send_failed"
  | "internal";

export type ErrorResponse = { error: { code: ErrorCode } };
