"use client";

import { type FormEvent, Fragment, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api, errorMessage } from "@/client/api";
import type { Thread } from "@/client/state";
import { LIMITS, type MessageDTO, type MessageStatus } from "@/shared/contract";

const STATUS: Record<MessageStatus, string> = {
  pending: "Enviando",
  sent: "Enviada",
  delivered: "Entregue",
  read: "Lida",
  error: "Não enviada",
};
const COUNTER_FROM = LIMITS.textLength - 200;
const NEAR_BOTTOM_PX = 120;

const timeFormat = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric" });

function Message({ message }: { message: MessageDTO }) {
  return (
    <li className={message.fromMe ? "message own" : "message"}>
      <span className="sr-only">{message.fromMe ? "Você:" : message.sender ? "" : "Contato:"}</span>
      {message.sender && <strong className="sender">{message.sender}</strong>}
      <p className={message.placeholder ? "body placeholder-text" : "body"}>{message.text}</p>
      <p className="meta">
        {message.edited && "Editada · "}
        <time dateTime={new Date(message.timestamp).toISOString()}>{timeFormat.format(message.timestamp)}</time>
        {message.status && <span className={message.status === "error" ? "failed" : undefined}> · {STATUS[message.status]}</span>}
      </p>
    </li>
  );
}

interface Props {
  thread: Thread;
  name: string;
  connected: boolean;
  draft: string;
  onDraft: (text: string) => void;
  onBack: () => void;
  onRetry: () => void;
}

export function ChatThread({ thread, name, connected, draft, onDraft, onBack, onRetry }: Props) {
  const { chatId, messages, status } = thread;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const atBottom = useRef(true);
  const last = messages.at(-1);

  useEffect(() => heading.current?.focus(), []);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && (atBottom.current || last?.fromMe)) element.scrollTop = element.scrollHeight;
  }, [last?.id, last?.fromMe, status]);

  const send = async () => {
    if (sending || !connected || !draft.trim()) return;
    setSending(true);
    setError(null);
    try {
      await api.send({ chatId, text: draft });
      onDraft("");
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code === "timeout"
          ? "O WhatsApp não confirmou a tempo. A mensagem pode ter sido enviada: confira antes de repetir."
          : errorMessage(cause),
      );
    } finally {
      setSending(false);
    }
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  return (
    <section className="thread" aria-labelledby="thread-title">
      <header>
        <button type="button" className="secondary back" onClick={onBack}>
          Voltar
        </button>
        <h2 id="thread-title" ref={heading} tabIndex={-1}>
          {name}
        </h2>
      </header>

      <div
        className="messages"
        ref={scroller}
        role="log"
        aria-label={`Mensagens com ${name}`}
        tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        }}
      >
        {status === "error" ? (
          <div className="empty">
            <p role="alert">Não foi possível carregar esta conversa.</p>
            <button type="button" className="secondary" onClick={onRetry}>
              Tentar de novo
            </button>
          </div>
        ) : messages.length === 0 ? (
          <p className="empty">{status === "loading" ? "Carregando mensagens…" : "Nenhuma mensagem carregada nesta conversa."}</p>
        ) : (
          <ol>
            {messages.map((message, index) => {
              const day = dayFormat.format(message.timestamp);
              const previous = messages[index - 1];
              return (
                <Fragment key={message.id}>
                  {(!previous || dayFormat.format(previous.timestamp) !== day) && <li className="day">{day}</li>}
                  <Message message={message} />
                </Fragment>
              );
            })}
          </ol>
        )}
      </div>

      <form className="composer" onSubmit={onSubmit}>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <label className="sr-only" htmlFor="composer-text">
          Mensagem para {name}
        </label>
        <textarea
          id="composer-text"
          rows={2}
          maxLength={LIMITS.textLength}
          placeholder={connected ? "Escreva uma mensagem" : "Aguardando conexão com o WhatsApp"}
          value={draft}
          readOnly={sending}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="primary" disabled={!connected || sending || !draft.trim()}>
          {sending ? "Enviando…" : "Enviar"}
        </button>
        <p className="muted hint">
          {draft.length >= COUNTER_FROM
            ? `${draft.length} de ${LIMITS.textLength} caracteres`
            : "Enter envia, Shift+Enter quebra a linha"}
        </p>
      </form>
    </section>
  );
}
