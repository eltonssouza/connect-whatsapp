"use client";

import { useState } from "react";
import { useWhatsApp } from "@/client/use-whatsapp";
import { ChatScreen } from "./chat-screen";
import { LinkScreen } from "./link-screen";

export function App() {
  const { connection, online, chats, thread, drafts, openChat, closeChat, setDraft } = useWhatsApp();
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      {connection && !online && (
        <p className="offline" role="alert">
          Sem contato com o servidor local. Tentando de novo.
        </p>
      )}
      {!connection ? (
        <main className="center">
          <p className="busy" role="status">
            Carregando o aplicativo…
          </p>
        </main>
      ) : connection.linked ? (
        <ChatScreen
          connection={connection}
          chats={chats}
          thread={thread}
          drafts={drafts}
          onDraft={setDraft}
          onOpenChat={openChat}
          onCloseChat={closeChat}
          onLoggedOut={(remoteLogout) =>
            setNotice(
              remoteLogout
                ? null
                : "A sessão foi apagada deste computador, mas o WhatsApp não confirmou. No celular, abra Aparelhos conectados e remova este aparelho.",
            )
          }
        />
      ) : (
        <LinkScreen connection={connection} notice={notice} />
      )}
    </>
  );
}
