"use client";

import { type FormEvent, type KeyboardEvent, useState } from "react";
import { api, errorMessage } from "@/client/api";
import { useNow } from "@/client/use-now";
import type { ConnectionReason, ConnectionSnapshot, LinkMethod } from "@/shared/contract";
import { parsePhone } from "@/shared/phone";
import { QrCode } from "./qr-code";

const REASONS: Record<ConnectionReason, string> = {
  link_expired: "O tempo para vincular acabou. Gere um novo código.",
  link_failed: "O WhatsApp encerrou a tentativa. Gere um novo código. Se repetir, sua conta pode exigir chave de acesso (passkey), que este aplicativo não suporta.",
  pairing_code_failed: "O WhatsApp não emitiu o código. Confira o número ou use o QR code.",
  forbidden: "O WhatsApp recusou esta sessão.",
  storage_failed: "Não foi possível acessar a pasta da sessão. Veja o terminal do aplicativo.",
};

const METHODS: { id: LinkMethod; label: string }[] = [
  { id: "qr", label: "QR code" },
  { id: "code", label: "Código no celular" },
];

function Countdown({ until }: { until: number }) {
  const seconds = Math.max(0, Math.ceil((until - useNow()) / 1_000));
  return (
    <p className="muted" role="timer">
      Expira em {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </p>
  );
}

export function LinkScreen({ connection, notice }: { connection: ConnectionSnapshot; notice: string | null }) {
  const [method, setMethod] = useState<LinkMethod>(connection.status === "waiting_code" ? "code" : "qr");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { status, qr, pairingCode, linkExpiresAt, reason } = connection;
  const active = linkExpiresAt !== null;

  const run = async (work: () => Promise<unknown>) => {
    setError(null);
    setPending(true);
    try {
      await work();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  const select = (next: LinkMethod) => {
    if (next === method) return;
    setMethod(next);
    setError(null);
    if (active) void run(api.cancelLink);
  };
  const onTabKey = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const next = method === "qr" ? "code" : "qr";
    select(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  const requestCode = (event: FormEvent) => {
    event.preventDefault();
    const digits = parsePhone(phone);
    if (!digits) {
      setError("Informe o número com código do país e DDD, por exemplo +55 11 98765-4321.");
      return;
    }
    void run(() => api.link({ method: "code", phone: digits }));
  };

  const feedback =
    error ??
    (active ? null : status === "logged_out" ? "Este aparelho foi desconectado pelo celular. Vincule de novo para continuar." : reason && REASONS[reason]) ??
    notice;

  return (
    <main className="center">
      <section className="link-card" aria-labelledby="link-title">
        <h1 id="link-title">Vincule seu WhatsApp</h1>
        <p className="muted">As mensagens passam só por este computador e pelos servidores do WhatsApp.</p>

        <div className="tabs" role="tablist" aria-label="Forma de vincular" onKeyDown={onTabKey}>
          {METHODS.map(({ id, label }) => (
            <button
              key={id}
              id={`tab-${id}`}
              type="button"
              role="tab"
              aria-selected={method === id}
              aria-controls="link-panel"
              tabIndex={method === id ? 0 : -1}
              onClick={() => select(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div id="link-panel" role="tabpanel" aria-labelledby={`tab-${method}`}>
          <ol className="steps">
            <li>No celular, abra o WhatsApp e entre em Aparelhos conectados.</li>
            <li>Toque em Conectar um aparelho.</li>
            <li>
              {method === "qr" ? "Aponte a câmera para o QR code." : "Escolha Conectar com número de telefone e digite o código."}
            </li>
          </ol>

          {feedback && (
            <p className="alert" role="alert">
              {feedback}
            </p>
          )}

          {active ? (
            <div className="attempt">
              {status === "waiting_qr" && qr ? (
                <QrCode value={qr} />
              ) : status === "waiting_code" && pairingCode ? (
                <p className="pairing-code" role="status" aria-label={`Código: ${pairingCode.split("").join(" ")}`}>
                  {pairingCode.slice(0, 4)}-{pairingCode.slice(4)}
                </p>
              ) : (
                <p className="busy" role="status">
                  Conectando ao WhatsApp…
                </p>
              )}
              <Countdown until={linkExpiresAt} />
              <button type="button" className="secondary" disabled={pending} onClick={() => void run(api.cancelLink)}>
                Cancelar
              </button>
            </div>
          ) : method === "qr" ? (
            <button type="button" className="primary" disabled={pending} onClick={() => void run(() => api.link({ method: "qr" }))}>
              Gerar QR code
            </button>
          ) : (
            <form onSubmit={requestCode} noValidate>
              <label htmlFor="link-phone">Número deste WhatsApp</label>
              <input
                id="link-phone"
                type="tel"
                autoComplete="tel"
                placeholder="+55 11 98765-4321"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
              />
              <button type="submit" className="primary" disabled={pending}>
                Gerar código
              </button>
            </form>
          )}
        </div>
        <p className="fine">
          Projeto independente, sem vínculo com o WhatsApp ou a Meta. Usa uma API não oficial, e a conta pode ser bloqueada.
        </p>
      </section>
    </main>
  );
}
