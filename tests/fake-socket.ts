import { EventEmitter } from "node:events";
import { type BaileysEventMap, type LIDMapping, makeEventBuffer } from "baileys";
import pino from "pino";
import { vi } from "vitest";
import type { AuthHandle, AuthStore } from "@/server/whatsapp/auth-store";
import type { WhatsAppSocket } from "@/server/whatsapp/session";

export class FakeSocket {
  /** O buffer de eventos verdadeiro do Baileys, que agrupa e descarta campos. */
  readonly ev = makeEventBuffer(pino({ level: "silent" }));
  readonly ws = new EventEmitter();
  /** Vínculos que o Baileys guardou, no formato dele: LID sem dispositivo e número com dispositivo. */
  readonly knownMappings = new Map<string, string>();
  readonly getPNsForLIDs = vi.fn(async (lids: string[]): Promise<LIDMapping[] | null> => {
    const found = lids.flatMap((lid) => {
      const pn = this.knownMappings.get(lid);
      return pn ? [{ lid, pn: pn.replace("@", ":0@") }] : [];
    });
    return found.length ? found : null;
  });
  readonly signalRepository = { lidMapping: { getPNsForLIDs: this.getPNsForLIDs } };
  user = { id: "5511900000000:3@s.whatsapp.net", lid: "777:3@lid", name: "Eu" };
  sendMessage = vi.fn();
  requestPairingCode = vi.fn(async () => "ABCD1234");
  logout = vi.fn(async () => {});
  end = vi.fn(async () => {});
  onWhatsApp = vi.fn();
  groupFetchAllParticipating = vi.fn(async (): Promise<Record<string, unknown>> => ({}));

  emit<T extends keyof BaileysEventMap>(event: T, arg: BaileysEventMap[T]) {
    this.ev.emit(event, arg);
  }
  close(statusCode?: number) {
    const error = Object.assign(new Error("closed"), { output: { statusCode } });
    this.emit("connection.update", { connection: "close", lastDisconnect: { error, date: new Date() } });
  }
  open() {
    this.emit("connection.update", { connection: "open" });
  }
  asSocket() {
    return this as unknown as WhatsAppSocket;
  }
}

export class FakeAuth implements AuthStore {
  linked = false;
  save = vi.fn(async () => {});
  clear = vi.fn(async () => {
    this.linked = false;
  });
  open = vi.fn(async (): Promise<AuthHandle> => {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const auth = this;
    return {
      state: { creds: {}, keys: {} } as AuthHandle["state"],
      save: this.save,
      get linked() {
        return auth.linked;
      },
    };
  });
}
