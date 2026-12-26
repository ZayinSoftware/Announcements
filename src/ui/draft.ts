import type { Announcement } from "../shared/announcement.js";
import {
  type AnnouncementContent,
  EMPTY_CONTENT,
  PICTURE_LIMITS,
  sameContent,
} from "../shared/content.js";
import { type AnnouncementsApi, newerAnnouncement, RequestError } from "./api.js";

/** How long after the last keystroke the work is saved. */
const SAVE_AFTER = 700;
/** How long after a save that could not get through the next one is tried. */
const RETRY_AFTER = 5_000;

export type Saving = "saved" | "saving" | "failed";

/** What is happening with a picture someone chose, or why it did not go in. */
export type Upload = "none" | "running" | "failed" | "too-large" | "unusable";

export interface DraftState {
  /** What is in the fields. */
  readonly content: AnnouncementContent;
  /** The announcement as the server last told it, or null while nothing has been saved. */
  readonly latest: Announcement | null;
  readonly saving: Saving;
  /** Someone else's newer version, while the person decides between it and their own. */
  readonly newer: Announcement | null;
  readonly upload: Upload;
}

/** The words someone opening an announcement continues from. */
export function wordsOf(announcement: Announcement | null): AnnouncementContent {
  return announcement?.work?.draft ?? announcement?.published ?? EMPTY_CONTENT;
}

/**
 * One announcement being worked on, saved as the person types.
 *
 * Saves go one at a time, each naming the version it started from. A save that could not get through is
 * tried again by itself, and what was typed stays here until it is stored. When someone else has saved
 * in the meantime nothing is overwritten: their version is offered, and saving waits for a choice.
 *
 * It belongs to the module and not to the editor on screen, so leaving the editor never drops work.
 */
export class Draft {
  readonly id: string;
  readonly #api: AnnouncementsApi;
  readonly #listeners = new Set<() => void>();
  #state: DraftState;
  #running: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Sent to the server without hearing back, so it may have been stored all the same. */
  #unconfirmed: AnnouncementContent | undefined;
  #uploading: Promise<void> | undefined;

  constructor(api: AnnouncementsApi, id: string, latest: Announcement | null) {
    this.id = id;
    this.#api = api;
    this.#state = {
      content: wordsOf(latest),
      latest,
      newer: null,
      saving: "saved",
      upload: "none",
    };
  }

  readonly state = (): DraftState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Whether everything typed is stored. */
  get settled(): boolean {
    const { newer, saving } = this.#state;
    return saving === "saved" && newer === null && !this.#unsaved;
  }

  edit(change: Partial<AnnouncementContent>): void {
    this.#set({ content: { ...this.#state.content, ...change } });
    if (this.#state.newer === null) {
      this.#set({ saving: this.#unsaved || this.#running !== undefined ? "saving" : "saved" });
      this.#saveAfter(this.#unsaved ? SAVE_AFTER : undefined);
    }
  }

  /** Saves now what is not saved yet. Whether everything is stored afterwards. */
  async flush(): Promise<boolean> {
    this.#saveAfter(undefined);
    this.#running ??= this.#save().finally(() => {
      this.#running = undefined;
    });
    await this.#running;
    return this.settled;
  }

  /** Puts a picture in, once it is uploaded. Until then the one that was there stays. */
  upload(file: Blob): void {
    if (file.size > PICTURE_LIMITS.bytes) {
      // Nothing is sent that would only be refused at the other end.
      this.#uploading = undefined;
      this.#set({ upload: "too-large" });
      return;
    }
    const uploading = this.#api.upload(file).then(
      ({ id }) => {
        // Another one chosen since, or none after all, is what counts.
        if (this.#uploading === uploading) {
          this.stopUpload();
          this.edit({ pictureId: id });
        }
      },
      (error: unknown) => {
        if (this.#uploading === uploading) {
          this.stopUpload();
          const code = error instanceof RequestError ? error.failure?.code : undefined;
          this.#set({
            upload:
              code === "ANNOUNCEMENTS_PICTURE_TOO_LARGE"
                ? "too-large"
                : code === "ANNOUNCEMENTS_PICTURE_UNUSABLE"
                  ? "unusable"
                  : "failed",
          });
        }
      },
    );
    this.#uploading = uploading;
    this.#set({ upload: "running" });
  }

  /** Forgets a picture that is still on its way, and what was wrong with the last one. */
  stopUpload(): void {
    this.#uploading = undefined;
    this.#set({ upload: "none" });
  }

  /** Like {@link flush}, after waiting for a picture that is on its way. */
  async finish(): Promise<boolean> {
    // What was typed does not wait for it.
    await this.flush();
    while (this.#uploading !== undefined) {
      await this.#uploading;
    }
    return this.flush();
  }

  /** Takes over what the server just said, keeping anything typed since. */
  adopt(latest: Announcement): void {
    const typed = this.#unsaved;
    this.#set({ latest, ...(typed ? {} : { content: wordsOf(latest) }) });
    if (typed) {
      this.#saveAfter(0);
    }
  }

  /** Looks for a newer version, for someone coming back to an editor that was left open. */
  async refresh(): Promise<void> {
    if (!this.settled || this.#state.latest === null) {
      return;
    }
    const found = await this.#api.find(this.id).catch(() => undefined);
    if (found !== undefined && this.settled) {
      this.adopt(found);
    }
  }

  /** Settles a conflict: with the newer version, or with this person's words on top of it. */
  resolve(keep: "mine" | "theirs"): void {
    const { newer } = this.#state;
    if (newer === null) {
      return;
    }
    this.#set({ latest: newer, newer: null });
    if (keep === "theirs") {
      this.#set({ content: wordsOf(newer), saving: "saved" });
    } else {
      void this.flush();
    }
  }

  get #unsaved(): boolean {
    return !sameContent(this.#state.content, wordsOf(this.#state.latest));
  }

  async #save(): Promise<void> {
    while (this.#unsaved && this.#state.newer === null) {
      const { content, latest } = this.#state;
      const version = latest?.work?.version;
      this.#set({ saving: "saving" });
      try {
        const answer =
          version === undefined
            ? await this.#api.create(this.id, content)
            : await this.#api.save(this.id, version, content);
        this.#unconfirmed = undefined;
        this.#set({ latest: answer });
      } catch (error) {
        if (!this.#recover(error, content)) {
          return;
        }
      }
    }
    this.#set({ saving: "saved" });
  }

  /** What to do about a save that was not accepted. Whether to go on saving. */
  #recover(error: unknown, sent: AnnouncementContent): boolean {
    const newer = newerAnnouncement(error);
    if (newer !== undefined) {
      const theirs = wordsOf(newer);
      // No one else wrote anything when it says what this person started from (it was published in the
      // meantime, say) or what they sent (an earlier save arrived after all). Carry on from there.
      const known = [wordsOf(this.#state.latest), sent, this.#unconfirmed].some(
        (words) => words !== undefined && sameContent(words, theirs),
      );
      this.#unconfirmed = undefined;
      this.#set(known ? { latest: newer } : { newer });
      return known;
    }
    if (
      error instanceof RequestError &&
      error.failure?.code === "ANNOUNCEMENTS_NOT_FOUND" &&
      this.#state.latest !== null
    ) {
      // Someone discarded it while this person was still writing. Their work starts it again.
      this.#set({ latest: null });
      return true;
    }
    if (!(error instanceof RequestError) || error.temporary) {
      this.#unconfirmed = sent;
      this.#saveAfter(RETRY_AFTER);
    }
    this.#set({ saving: "failed" });
    return false;
  }

  #saveAfter(milliseconds: number | undefined): void {
    clearTimeout(this.#timer);
    this.#timer =
      milliseconds === undefined ? undefined : setTimeout(() => void this.flush(), milliseconds);
  }

  #set(change: Partial<DraftState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
