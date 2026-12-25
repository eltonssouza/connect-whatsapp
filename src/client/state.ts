import {
  type ChatDTO,
  type ChatMessagesResponse,
  type ConnectionSnapshot,
  LIMITS,
  type MessageDTO,
  type ServerEvent,
} from "@/shared/contract";

export interface Thread {
  chatId: string;
  /** Endereço com que foi aberta; não muda quando `chatId` passa de LID para número. */
  openedAs: string;
  status: "loading" | "ready" | "error";
  messages: MessageDTO[];
  /** Mensagens ao vivo desde o início da última carga, para a resposta não as apagar. */
  live: MessageDTO[];
}

export interface AppState {
  /** O canal com o servidor local está aberto. */
  online: boolean;
  /** Null até o primeiro estado chegar. */
  connection: ConnectionSnapshot | null;
  chats: ChatDTO[];
  thread: Thread | null;
  /** Textos não enviados, por conversa. */
  drafts: Record<string, string>;
  /** Muda quando a conversa aberta precisa ser recarregada. */
  revision: number;
}

export type AppAction =
  | { type: "event"; event: ServerEvent }
  | { type: "offline" }
  | { type: "open"; chatId: string }
  | { type: "close" }
  | { type: "draft"; chatId: string; text: string }
  | { type: "loading"; chatId: string }
  | { type: "loaded"; requested: string; response: ChatMessagesResponse }
  | { type: "failed"; chatId: string };

export const INITIAL_STATE: AppState = {
  online: false,
  connection: null,
  chats: [],
  thread: null,
  drafts: {},
  revision: 0,
};

function merge(base: MessageDTO[], updates: MessageDTO[]): MessageDTO[] {
  const byId = new Map(base.map((message) => [message.id, message]));
  for (const message of updates) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-LIMITS.messagesPerChat);
}

function withConnection(state: AppState, connection: ConnectionSnapshot): AppState {
  return connection.linked ? { ...state, connection } : { ...state, connection, thread: null, drafts: {} };
}

function withDraft(drafts: AppState["drafts"], chatId: string, text: string): AppState["drafts"] {
  const next = { ...drafts, [chatId]: text };
  if (!text) delete next[chatId];
  return next;
}

/** Leva a conversa, a tela aberta e o rascunho para o novo endereço. */
function moveChat(state: AppState, from: string, to: string): AppState {
  if (from === to) return state;
  const { chats, drafts, thread } = state;
  const text = [drafts[to], drafts[from]].filter(Boolean).join("\n");
  return {
    ...state,
    chats: chats.some((chat) => chat.id === to)
      ? chats.filter((chat) => chat.id !== from)
      : chats.map((chat) => (chat.id === from ? { ...chat, id: to } : chat)),
    drafts: withDraft(withDraft(drafts, from, ""), to, text),
    thread: thread?.chatId === from ? { ...thread, chatId: to } : thread,
  };
}

function onEvent(state: AppState, event: ServerEvent): AppState {
  switch (event.type) {
    case "snapshot":
      return withConnection(
        { ...state, online: true, chats: event.chats, revision: state.revision + 1 },
        event.connection,
      );
    case "connection":
      return withConnection(state, event.connection);
    case "chats":
      return { ...state, chats: event.chats };
    case "moved":
      return moveChat(state, event.from, event.to);
    case "refresh":
      return { ...state, revision: state.revision + 1 };
    case "message": {
      const { thread } = state;
      if (thread?.chatId !== event.chatId) return state;
      const messages = merge(thread.messages, [event.message]);
      return { ...state, thread: { ...thread, messages, live: merge(thread.live, [event.message]) } };
    }
  }
}

export function reduce(state: AppState, action: AppAction): AppState {
  const { thread } = state;
  switch (action.type) {
    case "event":
      return onEvent(state, action.event);
    case "offline":
      return state.online ? { ...state, online: false } : state;
    case "open":
      if (thread?.chatId === action.chatId && thread.status !== "error") return state;
      return {
        ...state,
        thread: { chatId: action.chatId, openedAs: action.chatId, status: "loading", messages: [], live: [] },
        revision: state.revision + 1,
      };
    case "close":
      return { ...state, thread: null };
    case "draft": {
      // Um envio iniciado antes da mudança de endereço ainda usa o antigo.
      const chatId = thread?.openedAs === action.chatId ? thread.chatId : action.chatId;
      return { ...state, drafts: withDraft(state.drafts, chatId, action.text) };
    }
    case "loading":
      return thread?.chatId === action.chatId ? { ...state, thread: { ...thread, live: [] } } : state;
    case "loaded":
      if (thread?.chatId !== action.requested) return state;
      return {
        ...moveChat(state, action.requested, action.response.chatId),
        thread: {
          chatId: action.response.chatId,
          openedAs: thread.openedAs,
          status: "ready",
          messages: merge(action.response.messages, thread.live),
          live: thread.live,
        },
      };
    case "failed":
      return thread?.chatId === action.chatId ? { ...state, thread: { ...thread, status: "error" } } : state;
  }
}
