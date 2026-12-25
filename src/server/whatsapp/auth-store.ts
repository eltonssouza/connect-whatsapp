import { chmod, mkdir, rm } from "node:fs/promises";
import { type AuthenticationState, useMultiFileAuthState as loadMultiFileAuthState } from "baileys";

export interface AuthHandle {
  readonly state: AuthenticationState;
  /** O celular confirmou este aparelho. */
  readonly linked: boolean;
  save(): Promise<void>;
}

export interface AuthStore {
  /** Abre a sessão guardada; gravações de aberturas anteriores passam a ser ignoradas. */
  open(): Promise<AuthHandle>;
  clear(): Promise<void>;
}

/**
 * Sessão em arquivos. Todas as gravações passam por uma fila única com a limpeza, para que
 * uma gravação atrasada do socket nunca recrie uma sessão apagada.
 */
export class FileAuthStore implements AuthStore {
  readonly #directory: string;
  #queue: Promise<unknown> = Promise.resolve();
  #generation = 0;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async open(): Promise<AuthHandle> {
    const generation = ++this.#generation;
    const { state, saveCreds } = await this.#enqueue(async () => {
      // Só o dono lê as credenciais. No Windows o modo não tem efeito: vale a ACL herdada.
      await mkdir(this.#directory, { recursive: true, mode: 0o700 });
      await chmod(this.#directory, 0o700);
      return loadMultiFileAuthState(this.#directory);
    });
    const write = async (work: () => Promise<void>): Promise<void> => {
      if (generation === this.#generation) await this.#enqueue(work);
    };
    return {
      state: {
        creds: state.creds,
        keys: {
          get: (type, ids) => state.keys.get(type, ids),
          set: (data) => write(async () => state.keys.set(data)),
        },
      },
      // `me` sozinho não basta: o código de pareamento o preenche antes da confirmação.
      get linked() {
        return Boolean(state.creds.me?.id && state.creds.account);
      },
      save: () => write(saveCreds),
    };
  }

  async clear(): Promise<void> {
    this.#generation += 1;
    await this.#enqueue(() => rm(this.#directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.#queue.then(work);
    this.#queue = task.catch(() => {});
    return task;
  }
}
