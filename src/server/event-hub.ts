import type { ServerEvent } from "@/shared/contract";

type Listener = (event: ServerEvent) => void;

export class EventHub {
  readonly #listeners = new Set<Listener>();

  get size(): number {
    return this.#listeners.size;
  }

  readonly emit = (event: ServerEvent): void => {
    for (const listener of [...this.#listeners]) listener(event);
  };

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}
