import { normalizeMessageContent, type WAMessage, WAMessageStubType } from "baileys";
import { cleanName, limitText } from "./text";

export interface MessageContent {
  text: string;
  placeholder: boolean;
}

/** Chaves que acompanham outras mensagens ou são controle do protocolo, sem conteúdo visível. */
const INVISIBLE_KEYS = new Set([
  "messageContextInfo",
  "senderKeyDistributionMessage",
  "fastRatchetKeySenderKeyDistributionMessage",
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "pollUpdateMessage",
  "encEventResponseMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "secretEncryptedMessage",
  "deviceSentMessage",
]);

const MAX_TITLE_LENGTH = 200;

const label = (name: string, detail?: string | null): MessageContent => ({
  text: detail?.trim() ? `[${name}] ${limitText(detail.trim())}` : `[${name}]`,
  placeholder: true,
});

/** Nomes de arquivo, contato, local e afins: uma linha curta. */
function title(value: string | null | undefined): string {
  const name = cleanName(value, MAX_TITLE_LENGTH + 1);
  const characters = Array.from(name);
  return characters.length > MAX_TITLE_LENGTH ? `${characters.slice(0, MAX_TITLE_LENGTH).join("")}…` : name;
}

/** Converte o conteúdo do WhatsApp em texto exibível; null quando não há nada a mostrar. */
export function describeMessage(message: Pick<WAMessage, "message" | "messageStubType">): MessageContent | null {
  const content = normalizeMessageContent(message.message);
  if (!content)
    return message.messageStubType === WAMessageStubType.CIPHERTEXT ? label("Mensagem ainda não decifrada") : null;

  const text = content.conversation || content.extendedTextMessage?.text;
  if (text) return { text: limitText(text), placeholder: false };
  if (content.imageMessage) return label("Imagem", content.imageMessage.caption);
  if (content.videoMessage) return label(content.videoMessage.gifPlayback ? "GIF" : "Vídeo", content.videoMessage.caption);
  if (content.ptvMessage) return label("Mensagem de vídeo");
  if (content.audioMessage) return label(content.audioMessage.ptt ? "Mensagem de voz" : "Áudio");
  if (content.documentMessage)
    return label("Documento", content.documentMessage.caption || title(content.documentMessage.fileName));
  if (content.stickerMessage) return label("Figurinha");
  if (content.contactMessage) return label("Contato", title(content.contactMessage.displayName));
  if (content.contactsArrayMessage) return label("Contatos", title(content.contactsArrayMessage.displayName));
  if (content.locationMessage) return label("Localização", title(content.locationMessage.name));
  if (content.liveLocationMessage) return label("Localização em tempo real");
  const poll =
    content.pollCreationMessage ?? content.pollCreationMessageV2 ?? content.pollCreationMessageV3;
  if (poll) return label("Enquete", title(poll.name));
  if (content.eventMessage) return label("Evento", title(content.eventMessage.name));

  const visible = Object.entries(content).some(([key, value]) => value != null && !INVISIBLE_KEYS.has(key));
  return visible ? label("Mensagem não suportada") : null;
}
