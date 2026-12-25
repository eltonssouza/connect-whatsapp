"use client";

import { useCallback, useEffect, useReducer } from "react";
import type { ServerEvent } from "@/shared/contract";
import { api } from "./api";
import { INITIAL_STATE, reduce } from "./state";

const RETRY_MS = 3_000;

export function useWhatsApp() {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);
  const chatId = state.thread?.chatId;
  const { revision } = state;

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource("/api/events");
      source.onmessage = (message: MessageEvent<string>) =>
        dispatch({ type: "event", event: JSON.parse(message.data) as ServerEvent });
      source.onerror = () => {
        dispatch({ type: "offline" });
        // O navegador tenta de novo sozinho, exceto quando a resposta não foi um stream.
        if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, RETRY_MS);
      };
    };
    connect();
    return () => {
      clearTimeout(retry);
      source.close();
    };
  }, []);

  useEffect(() => {
    if (!chatId) return;
    let current = true;
    dispatch({ type: "loading", chatId });
    api.messages(chatId).then(
      (response) => current && dispatch({ type: "loaded", requested: chatId, response }),
      () => current && dispatch({ type: "failed", chatId }),
    );
    return () => {
      current = false;
    };
  }, [chatId, revision]);

  const openChat = useCallback((id: string) => dispatch({ type: "open", chatId: id }), []);
  const closeChat = useCallback(() => dispatch({ type: "close" }), []);
  const setDraft = useCallback((id: string, text: string) => dispatch({ type: "draft", chatId: id, text }), []);
  return { ...state, openChat, closeChat, setDraft };
}
