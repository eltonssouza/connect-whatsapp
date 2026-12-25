import "server-only";
import {
  type AuthenticationState,
  Browsers,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  makeWASocket,
  type WAVersion,
} from "baileys";
import pino, { type Logger } from "pino";
import { readConfig } from "./config";
import { EventHub } from "./event-hub";
import { FileAuthStore } from "./whatsapp/auth-store";
import { MessageStore } from "./whatsapp/message-store";
import { WhatsAppSession } from "./whatsapp/session";

const VERSION_TIMEOUT_MS = 5_000;

export interface Runtime {
  hub: EventHub;
  logger: Logger;
  session: WhatsAppSession;
  store: MessageStore;
}

function createRuntime(): Runtime {
  const config = readConfig();
  const logger = pino({ level: config.logLevel, base: undefined });
  // Os logs internos do Baileys incluem chaves, números e nós do protocolo; o app registra só códigos.
  const baileysLogger = pino({ level: "silent" });
  const hub = new EventHub();
  const store = new MessageStore(hub.emit);

  const createSocket = (auth: AuthenticationState, version: WAVersion | undefined) =>
    makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, baileysLogger) },
      browser: Browsers.macOS("Chrome"),
      logger: baileysLogger,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      getMessage: async (key) => store.getRawMessage(key),
    });

  const session = new WhatsAppSession({
    auth: new FileAuthStore(config.sessionDirectory),
    store,
    createSocket,
    fetchVersion: async () => {
      const latest = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(VERSION_TIMEOUT_MS) });
      return latest.isLatest ? latest.version : undefined;
    },
    emit: hub.emit,
    logger,
  });
  return { hub, logger, session, store };
}

const holder = globalThis as typeof globalThis & { __connectWhatsApp?: Runtime };

/** Uma instância por processo: HMR e bundles separados de rotas não podem criar outro socket. */
export function getRuntime(): Runtime {
  return (holder.__connectWhatsApp ??= createRuntime());
}
