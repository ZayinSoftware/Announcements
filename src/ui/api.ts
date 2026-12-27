import type { ModuleUiApiClient } from "@ekklesia/module-ui-sdk";
import type {
  Announcement,
  AnnouncementFailure,
  AnnouncementList,
  PastAnnouncements,
  Picture,
} from "../shared/announcement.js";
import type { AnnouncementContent } from "../shared/content.js";

/** A request that did not do what was asked. */
export class RequestError extends Error {
  /** What the module said, or undefined when it never answered in its own words. */
  readonly failure: AnnouncementFailure | undefined;
  /** Whether asking again could go better: the network or the server failed, not the request. */
  readonly temporary: boolean;

  constructor(failure: AnnouncementFailure | undefined, status: number | undefined) {
    super(failure?.message ?? "The request could not be completed.");
    this.name = "RequestError";
    this.failure = failure;
    this.temporary = status === undefined || status >= 500 || status === 429;
  }
}

/** The announcement as it is now, when a request was refused because it had changed. */
export function newerAnnouncement(error: unknown): Announcement | undefined {
  return error instanceof RequestError && error.failure?.code === "ANNOUNCEMENTS_CHANGED"
    ? error.failure.announcement
    : undefined;
}

/** An address is let go of this many seconds before it stops working. */
const TIME_TO_LOAD = 60;

/** Whatever an answer is, the pictures it tells of. */
function picturesIn(answer: unknown): readonly Picture[] {
  const { announcement, announcements, pictures } = (answer ?? {}) as {
    readonly announcement?: Announcement;
    readonly announcements?: readonly Announcement[];
    readonly pictures?: readonly Picture[];
  };
  return [announcement, ...(announcements ?? [])]
    .flatMap((told) => told?.pictures ?? [])
    .concat(pictures ?? []);
}

export interface AnnouncementsApi {
  /** Where a picture is, as far as the server has told. The address stays the same for as long as it
   * works, so what is on the page is not fetched again with every save. */
  picture(id: string | null): Picture | undefined;
  upload(file: Blob): Promise<Picture>;
  list(): Promise<AnnouncementList>;
  past(offset: number): Promise<PastAnnouncements>;
  find(id: string): Promise<Announcement>;
  create(id: string, content: AnnouncementContent): Promise<Announcement>;
  save(id: string, version: number, content: AnnouncementContent): Promise<Announcement>;
  discard(id: string, version: number): Promise<Announcement | null>;
  duplicate(id: string, copyId: string): Promise<Announcement>;
  markReady(id: string, ready: boolean): Promise<Announcement>;
  publish(id: string, version: number): Promise<Announcement>;
  takeDown(id: string): Promise<Announcement>;
  putBack(id: string): Promise<Announcement>;
}

/** This module's own API. Paths are relative to its root, which only the host knows. */
export function createApi(client: ModuleUiApiClient): AnnouncementsApi {
  const known = new Map<string, { readonly picture: Picture; readonly until: number }>();

  function learn(picture: Picture): void {
    if ((known.get(picture.id)?.until ?? 0) < Date.now()) {
      const until = Date.now() + (picture.validFor - TIME_TO_LOAD) * 1000;
      known.set(picture.id, { picture, until });
    }
  }

  function request<Result>(path: string, method = "GET", body?: unknown): Promise<Result> {
    return send(
      path,
      method === "GET"
        ? undefined
        : {
            method,
            // Work typed just before the page closes still arrives.
            keepalive: true,
            ...(body === undefined
              ? {}
              : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
          },
    );
  }

  async function send<Result>(path: string, init: RequestInit | undefined): Promise<Result> {
    let response: Response;
    try {
      response = await client.request(path, init);
    } catch {
      throw new RequestError(undefined, undefined);
    }
    const answer: unknown = await response.json().catch(() => undefined);
    picturesIn(answer).forEach(learn);
    if (!response.ok || answer === undefined) {
      const code = (answer as { code?: unknown } | null | undefined)?.code;
      throw new RequestError(
        typeof code === "string" && code.startsWith("ANNOUNCEMENTS_")
          ? (answer as AnnouncementFailure)
          : undefined,
        response.status,
      );
    }
    return answer as Result;
  }

  const act = (id: string, action: string, body?: unknown) =>
    request<Announcement>(`items/${id}/${action}`, "POST", body);

  return {
    create: (id, content) => request("items", "POST", { content, id }),
    discard: (id, version) => request(`items/${id}/discard`, "POST", { version }),
    duplicate: (id, copyId) => act(id, "duplicate", { id: copyId }),
    find: async (id) => (await request<{ announcement: Announcement }>(`items/${id}`)).announcement,
    list: () => request("items"),
    markReady: (id, ready) => act(id, "ready", { ready }),
    past: (offset) => request(`past?offset=${offset}`),
    picture: (id) => (id === null ? undefined : known.get(id)?.picture),
    publish: (id, version) => act(id, "publish", { version }),
    putBack: (id) => act(id, "put-back"),
    save: (id, version, content) => request(`items/${id}/draft`, "PUT", { content, version }),
    takeDown: (id) => act(id, "take-down"),
    upload: async (file) => {
      const picture = await send<Picture>("pictures", {
        body: file,
        headers: { "content-type": "application/octet-stream" },
        method: "POST",
      });
      learn(picture);
      return picture;
    },
  };
}

/** A new announcement's id. `crypto.randomUUID` is missing on a page that is not served over HTTPS,
 * which a church's own network may well be. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
