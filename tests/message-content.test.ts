import type { WAMessage } from "baileys";
import { describe, expect, it } from "vitest";
import { describeMessage } from "@/server/whatsapp/message-content";

const describeContent = (message: WAMessage["message"], messageStubType?: number) =>
  describeMessage({ message, messageStubType });

describe("describeMessage", () => {
  it.each<[string, WAMessage["message"], string, boolean]>([
    ["texto simples", { conversation: "oi" }, "oi", false],
    ["texto estendido", { extendedTextMessage: { text: "olá" } }, "olá", false],
    ["temporária", { ephemeralMessage: { message: { conversation: "some" } } }, "some", false],
    ["imagem", { imageMessage: {} }, "[Imagem]", true],
    ["imagem com legenda", { imageMessage: { caption: "praia" } }, "[Imagem] praia", true],
    ["visualização única", { viewOnceMessageV2: { message: { videoMessage: {} } } }, "[Vídeo]", true],
    ["áudio", { audioMessage: {} }, "[Áudio]", true],
    ["voz", { audioMessage: { ptt: true } }, "[Mensagem de voz]", true],
    ["documento", { documentMessage: { fileName: "a.pdf" } }, "[Documento] a.pdf", true],
    ["figurinha", { stickerMessage: {} }, "[Figurinha]", true],
    ["contato", { contactMessage: { displayName: "Ana" } }, "[Contato] Ana", true],
    ["local", { locationMessage: {} }, "[Localização]", true],
    ["enquete", { pollCreationMessageV3: { name: "Almoço?" } }, "[Enquete] Almoço?", true],
    ["tipo desconhecido", { orderMessage: {} }, "[Mensagem não suportada]", true],
    ["indecifrável", undefined, "[Mensagem ainda não decifrada]", true],
  ])("%s", (name, message, text, placeholder) =>
    expect(describeContent(message, name === "indecifrável" ? 2 : undefined)).toEqual({ text, placeholder }),
  );

  it.each<[string, WAMessage["message"]]>([
    ["vazia", undefined],
    ["reação", { reactionMessage: { text: "ok" } }],
    ["protocolo", { protocolMessage: {} }],
    ["chave de grupo", { senderKeyDistributionMessage: {} }],
  ])("ignora %s", (_name, message) => expect(describeContent(message)).toBeNull());

  it("lê o texto mesmo com metadados junto", () =>
    expect(describeContent({ messageContextInfo: {}, senderKeyDistributionMessage: {}, conversation: "oi" })?.text).toBe("oi"));

  it("corta textos e legendas em 64 KiB, sem partir caracteres, e avisa", () => {
    for (const message of [{ conversation: "é😀".repeat(20_000) }, { imageMessage: { caption: "é😀".repeat(20_000) } }]) {
      const { text } = describeContent(message)!;
      expect(text).toMatch(/\[Texto cortado: passou de 64 KiB\]$/);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64 * 1024 + 100);
      expect(text).not.toContain("\uFFFD");
      // Lança erro se um par substituto tiver sido partido.
      expect(() => encodeURIComponent(text)).not.toThrow();
    }
    expect(describeContent({ conversation: "a".repeat(64 * 1024) })?.text).toHaveLength(64 * 1024);
  });
  it("limita e limpa nomes de arquivo", () => {
    expect(describeContent({ documentMessage: { fileName: `nota\u202Efdp.exe${"x".repeat(1_000)}` } })?.text).toBe(
      `[Documento] notafdp.exe${"x".repeat(189)}…`,
    );
  });
});
