"use client";

import { type FormEvent, useEffect, useState } from "react";
import { api, errorMessage } from "@/client/api";
import type { Thread } from "@/client/state";
import { useNow } from "@/client/use-now";
import type { ChatDTO, ConnectionSnapshot } from "@/shared/contract";
import { ChatThread } from "./chat-thread";
import { Dialog } from "./dialog";

interface Props {
  connection: ConnectionSnapshot;
  chats: ChatDTO[];
  thread: Thread | null;
  drafts: Record<string, string>;
  onDraft: (chatId: string, text: string) => void;
  onOpenChat: (chatId: string) => void;
  onCloseChat: () => void;
  onLoggedOut: (remoteLogout: boolean) => void;
}

const STATUS_LABEL: Partial<Record<ConnectionSnapshot["status"], string>> = {
  connected: "Conectado",
  connecting: "Conectando",
  reconnecting: "Reconectando",
  replaced: "Em uso em outro lugar",
};

const timeFormat = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });

function shortTime(timestamp: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return (date.toDateString() === new Date().toDateString() ? timeFormat : dateFormat).format(date);
}

function RetryCountdown({ until }: { until: number }) {
  const seconds = Math.ceil((until - useNow()) / 1_000);
  return <>{seconds > 0 ? ` Nova tentativa em ${seconds} s.` : " Tentando agora."}</>;
}

function ConnectionBanner({ connection }: { connection: ConnectionSnapshot }) {
  const [error, setError] = useState<string | null>(null);
  const { status, reason, retryAt } = connection;
  if (status === "connected" || status === "connecting") return null;
  const text =
    status === "replaced"
      ? "Esta sessão foi aberta por outro programa, então paramos de usá-la aqui."
      : status === "reconnecting"
        ? "A conexão com o WhatsApp caiu."
        : reason === "forbidden"
          ? "O WhatsApp recusou esta sessão. A conta pode estar restrita: confira no celular."
          : "Não foi possível acessar a sessão guardada. Veja o terminal do aplicativo.";
  return (
    <div className="banner" role="status">
      <p>
        {text}
        {status === "reconnecting" && retryAt !== null && <RetryCountdown until={retryAt} />}
        {error && <strong> {error}</strong>}
      </p>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          setError(null);
          api.reconnect().catch((cause: unknown) => setError(errorMessage(cause)));
        }}
      >
        {status === "replaced" ? "Usar aqui" : "Tentar agora"}
      </button>
    </div>
  );
}

function NewChatDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (chatId: string) => void }) {
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      onOpen((await api.startChat({ phone })).chatId);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setPending(false);
    }
  };
  return (
    <Dialog title="Nova conversa" onClose={onClose}>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label htmlFor="new-chat-phone">Número com código do país e DDD</label>
        <input
          id="new-chat-phone"
          type="tel"
          placeholder="+55 11 98765-4321"
          value={phone}
          aria-invalid={error !== null}
          aria-describedby={error ? "new-chat-error" : undefined}
          onChange={(event) => setPhone(event.target.value)}
        />
        {error && (
          <p id="new-chat-error" className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="primary" disabled={pending}>
            {pending ? "Verificando…" : "Abrir conversa"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DisconnectDialog({ onClose, onLoggedOut }: { onClose: () => void; onLoggedOut: Props["onLoggedOut"] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      onLoggedOut((await api.logout()).remoteLogout);
    } catch (cause) {
      setError(errorMessage(cause));
      setPending(false);
    }
  };
  return (
    <Dialog title="Desconectar este aparelho?" onClose={onClose}>
      <p>A sessão e as conversas carregadas serão apagadas deste computador. Nada muda no celular.</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>
          Cancelar
        </button>
        <button type="button" className="danger" disabled={pending} onClick={() => void confirm()}>
          {pending ? "Desconectando…" : "Desconectar"}
        </button>
      </div>
    </Dialog>
  );
}

export function ChatScreen({
  connection,
  chats,
  thread,
  drafts,
  onDraft,
  onOpenChat,
  onCloseChat,
  onLoggedOut,
}: Props) {
  const [dialog, setDialog] = useState<"new" | "disconnect" | null>(null);
  const connected = connection.status === "connected";
  const openChat = thread ? chats.find((chat) => chat.id === thread.chatId) : undefined;
  const openChatId = openChat?.id;
  const openChatUnread = openChat?.unread ?? 0;
  const openChatReceived = openChat?.received;

  const back = (chatId: string) => {
    onCloseChat();
    // Em telas estreitas a lista só reaparece depois da renderização.
    setTimeout(() => document.getElementById(`chat-${chatId}`)?.focus());
  };

  useEffect(() => {
    if (!openChatId || !openChatUnread) return;
    const markRead = () => {
      // Falhar aqui só mantém o contador; o pedido só se repete quando ele muda, chega outra mensagem ou a aba volta a aparecer.
      if (document.visibilityState === "visible") api.markRead(openChatId).catch(() => {});
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [openChatId, openChatUnread, openChatReceived]);

  return (
    <main className={thread ? "chat-screen has-thread" : "chat-screen"}>
      <section className="sidebar" aria-label="Conversas">
        <header>
          <div>
            <h1>Conversas</h1>
            <p className={`connection ${connected ? "ok" : "warn"}`} role="status">
              {STATUS_LABEL[connection.status] ?? "Desconectado"}
              {connected && connection.user?.phone ? ` · ${connection.user.phone}` : ""}
            </p>
          </div>
          <button type="button" className="secondary" onClick={() => setDialog("disconnect")}>
            Desconectar
          </button>
        </header>
        <ConnectionBanner connection={connection} />
        <button type="button" className="primary new-chat" disabled={!connected} onClick={() => setDialog("new")}>
          Nova conversa
        </button>
        {chats.length === 0 ? (
          <p className="empty">
            {connected
              ? "Nenhuma conversa ainda. As recentes aparecem quando o celular as sincroniza; você também pode iniciar uma por número."
              : "As conversas aparecem aqui depois da conexão."}
          </p>
        ) : (
          <ul className="chat-list">
            {chats.map((chat) => (
              <li key={chat.id}>
                <button
                  id={`chat-${chat.id}`}
                  type="button"
                  aria-current={chat.id === thread?.chatId ? "true" : undefined}
                  onClick={() => onOpenChat(chat.id)}
                >
                  <span className="chat-name">{chat.name}</span>
                  <time dateTime={new Date(chat.lastActivity).toISOString()}>{shortTime(chat.lastActivity)}</time>
                  <span className="chat-preview">{chat.preview ?? "Sem mensagens carregadas"}</span>
                  {chat.unread > 0 && (
                    <span className="unread">
                      {chat.unread}
                      <span className="sr-only"> não lidas</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {thread ? (
        <ChatThread
          key={thread.openedAs}
          thread={thread}
          name={openChat?.name ?? "Conversa"}
          connected={connected}
          draft={drafts[thread.chatId] ?? ""}
          onDraft={(text) => onDraft(thread.chatId, text)}
          onBack={() => back(thread.chatId)}
          onRetry={() => onOpenChat(thread.chatId)}
        />
      ) : (
        <section className="thread placeholder">
          <p>Escolha uma conversa para ler e responder.</p>
        </section>
      )}

      {dialog === "new" && <NewChatDialog onClose={() => setDialog(null)} onOpen={onOpenChat} />}
      {dialog === "disconnect" && <DisconnectDialog onClose={() => setDialog(null)} onLoggedOut={onLoggedOut} />}
    </main>
  );
}
