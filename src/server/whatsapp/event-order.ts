import type { BaileysEventMap, WAMessage, WAMessageKey, WAMessageUpdate, WASocket } from "baileys";

const messageKey = ({ remoteJid, id, fromMe }: WAMessageKey) => `${remoteJid}|${id}|${Boolean(fromMe)}`;

/**
 * O buffer do Baileys funde eventos da mesma mensagem pelo id, sem comparar autores: a edição de
 * um membro do grupo chegaria já misturada à mensagem de outro. Aqui, edições, exclusões e ids
 * repetidos por outro autor esperam o buffer esvaziar e chegam depois, com o autor de cada um.
 * Devolve a função que entrega já tudo o que estiver no buffer ou à espera dele.
 */
export function separateAuthors(ev: WASocket["ev"]): () => void {
  const emit = ev.emit.bind(ev);
  const authors = new Map<string, WAMessageKey["participant"]>();
  let held: (() => void)[] = [];

  /** O primeiro autor visto com um id é o dono dele até o buffer esvaziar. */
  const isFirstAuthor = ({ key }: WAMessage) => {
    const id = messageKey(key);
    if (!authors.has(id)) authors.set(id, key.participant);
    return authors.get(id) === key.participant;
  };

  ev.emit = (event, arg) => {
    if (!ev.isBuffering()) return emit(event, arg);
    if (event === "messaging-history.set") {
      (arg as BaileysEventMap["messaging-history.set"]).messages.forEach(isFirstAuthor);
      return emit(event, arg);
    }
    if (event === "messages.upsert") {
      const batch = arg as BaileysEventMap["messages.upsert"];
      const messages = batch.messages.filter(isFirstAuthor);
      const rest = batch.messages.filter((message) => !messages.includes(message));
      if (rest.length) held.push(() => emit("messages.upsert", { ...batch, messages: rest }));
      return messages.length ? emit("messages.upsert", { ...batch, messages }) : true;
    }
    if (event === "messages.update") {
      const updates = arg as WAMessageUpdate[];
      const content = updates.filter(({ update }) => update.message !== undefined);
      const rest = updates.filter(({ update }) => update.message === undefined);
      if (content.length) held.push(() => emit("messages.update", content));
      return rest.length ? emit("messages.update", rest) : true;
    }
    return emit(event, arg);
  };

  const releaseHeld = () => {
    if (ev.isBuffering()) return;
    authors.clear();
    const release = held;
    held = [];
    for (const deliver of release) deliver();
  };
  // Chamado depois que os ouvintes de cada evento já receberam o conteúdo do buffer.
  ev.process(releaseHeld);
  return () => {
    ev.flush();
    // Um buffer só com eventos retidos esvazia sem emitir nada.
    releaseHeld();
  };
}
