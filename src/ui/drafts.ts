import type { Draft } from "./draft.js";

/**
 * The announcements someone is working on. One stays here for as long as its editor is open, and after
 * that until everything typed in it is stored, so going back to it always leads to the same work.
 */
export class Drafts {
  readonly #drafts = new Map<string, Draft>();
  readonly #listeners = new Set<() => void>();
  readonly #onStored: () => void;
  #open: Draft | undefined;
  #unsaved: readonly Draft[] = [];

  /** `onStored` hears when work that was left behind is stored after all: once there is a connection
   * again, or once its picture is there. */
  constructor(onStored: () => void) {
    this.#onStored = onStored;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** What was left while it could not be stored: there was no connection, or someone else had changed
   * it. */
  readonly unsaved = (): readonly Draft[] => this.#unsaved;

  find(id: string): Draft | undefined {
    return this.#drafts.get(id);
  }

  /** Has a draft ready for the editor that is about to open. */
  add(draft: Draft): void {
    this.#drafts.set(draft.id, draft);
  }

  opened(draft: Draft): void {
    this.add(draft);
    this.#open = draft;
  }

  /** Stores what an editor leaves behind, and lets go of it once that has worked. */
  async closed(draft: Draft): Promise<void> {
    if (this.#open === draft) {
      this.#open = undefined;
    }
    const uploading = draft.state().upload === "running";
    if (await draft.finish()) {
      this.#release(draft);
      if (uploading) {
        this.#onStored();
      }
    } else if (!this.#unsaved.includes(draft)) {
      this.#setUnsaved([...this.#unsaved, draft]);
      const stop = draft.subscribe(() => {
        if (draft.settled) {
          stop();
          this.#setUnsaved(this.#unsaved.filter((other) => other !== draft));
          this.#release(draft);
          this.#onStored();
        }
      });
    }
  }

  async flush(): Promise<void> {
    await Promise.all([...this.#drafts.values()].map((draft) => draft.flush()));
  }

  refresh(): void {
    for (const draft of this.#drafts.values()) {
      void draft.refresh();
    }
  }

  /** Lets go of work that is stored, unless someone went back to it. */
  #release(draft: Draft): void {
    if (this.#open !== draft && this.#drafts.get(draft.id) === draft) {
      this.#drafts.delete(draft.id);
    }
  }

  #setUnsaved(unsaved: readonly Draft[]): void {
    this.#unsaved = unsaved;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
