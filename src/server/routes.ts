import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import type {
  ModuleHttpRouteRegistrar,
  ModuleRouteDefinitionInput,
  ModuleRouteHandlerContext,
} from "@ekklesia/module-sdk";
import type { Announcement, AnnouncementList, PastAnnouncements } from "../shared/announcement.js";
import { type AnnouncementContent, isId, PICTURE_LIMITS, parseContent } from "../shared/content.js";
import { dayInZone } from "../shared/dates.js";
import { type Announcements, createAnnouncements, type Viewer } from "./announcements.js";
import { AnnouncementsError, answer } from "./errors.js";
import { createPictures, PICTURE_BUCKET, type Pictures } from "./pictures.js";
import { createRotation } from "./rotation.js";
import { readSettings } from "./settings.js";
import type { Screens } from "./signage.js";

const PAST_PAGE_SIZE = 24;
/** Room for every field at its longest, however it is escaped. */
const MAX_BODY_BYTES = 16_384;

type Context = ModuleRouteHandlerContext<ModuleDatabaseExecutor>;

interface Call {
  readonly announcements: Announcements;
  readonly context: Context;
  readonly pictures: Pictures;
  readonly request: Request;
  readonly viewer: Viewer;
}

function invalidRequest(): AnnouncementsError {
  return new AnnouncementsError("ANNOUNCEMENTS_INVALID_REQUEST");
}

function requireId(value: unknown): string {
  if (!isId(value)) {
    throw invalidRequest();
  }
  return value;
}

/** A JSON object with exactly the named fields. */
async function readBody<Field extends string>(
  request: Request,
  fields: readonly Field[],
): Promise<Readonly<Record<Field, unknown>>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw invalidRequest();
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw invalidRequest();
  }
  const names = Object.keys(body);
  if (names.length !== fields.length || !fields.every((field) => names.includes(field))) {
    throw invalidRequest();
  }
  return body as Readonly<Record<Field, unknown>>;
}

function requireContent(value: unknown): AnnouncementContent {
  const parsed = parseContent(value);
  if ("invalidField" in parsed) {
    throw invalidRequest();
  }
  return parsed.content;
}

function requireVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw invalidRequest();
  }
  return value;
}

/**
 * The module's own API. Reading needs `announcements.read`, working on drafts `announcements.write`,
 * and everything that changes what people see `announcements.publish`; Ekklesia checks the route's
 * permission before a handler runs.
 *
 * The two reading routes answer everyone who may read, and add the unpublished work only for someone
 * who may write.
 */
export function registerRoutes(
  http: ModuleHttpRouteRegistrar<ModuleDatabaseExecutor>,
  screens: Pick<Screens, "changed" | "connected">,
  now: () => Date,
): void {
  function route(
    method: ModuleRouteDefinitionInput["method"],
    path: ModuleRouteDefinitionInput["path"],
    permission: "announcements.read" | "announcements.write" | "announcements.publish",
    respond: (call: Call) => Promise<unknown>,
    body: Pick<ModuleRouteDefinitionInput, "bodyMode" | "maxBodyBytes"> = {
      maxBodyBytes: method === "GET" ? 0 : MAX_BODY_BYTES,
    },
  ): void {
    http.route({
      handler: (request, context) =>
        answer(async () => {
          const { timeZone } = readSettings(context.config);
          const viewer: Viewer = {
            maySeeDrafts:
              permission !== "announcements.read" ||
              (await context.authorization.check("announcements.write")),
            timeZone,
            today: dayInZone(now(), timeZone),
          };
          const { database } = context.services;
          const pictures = createPictures(database, context.storage.bucket(PICTURE_BUCKET), now);
          const announcements = createAnnouncements(database, pictures, now);
          return Response.json(
            await respond({ announcements, context, pictures, request, viewer }),
          );
        }),
      ...body,
      method,
      path,
      permission,
    });
  }

  const idOf = (call: Call) => requireId(call.context.params.id);

  /** Everything that changes what people see goes through here, so the screens hear of it. */
  const show = async (change: Promise<Announcement>) => {
    const announcement = await change;
    screens.changed(announcement.id);
    return announcement;
  };

  route("GET", "/items", "announcements.read", async (call): Promise<AnnouncementList> => {
    const { timeZone, timeZoneKnown } = readSettings(call.context.config);
    const rotation = createRotation(call.context.services.database, timeZone);
    return {
      ...(await call.announcements.list(call.viewer)),
      // Without a Signage nothing shows them, whatever it showed before.
      screens: !screens.connected ? "none" : (await rotation.everUsed()) ? "used" : "unused",
      timeZone,
      timeZoneKnown,
      today: call.viewer.today,
    };
  });

  route("GET", "/past", "announcements.read", (call): Promise<PastAnnouncements> => {
    const offset = new URL(call.request.url).searchParams.get("offset") ?? "0";
    if (!/^\d{1,6}$/u.test(offset)) {
      throw invalidRequest();
    }
    return call.announcements.past(call.viewer, { limit: PAST_PAGE_SIZE, offset: Number(offset) });
  });

  route("GET", "/items/:id", "announcements.read", async (call) => ({
    announcement: await call.announcements.find(call.viewer, idOf(call)),
    today: call.viewer.today,
    ...readSettings(call.context.config),
  }));

  route("POST", "/items", "announcements.write", async (call) => {
    const body = await readBody(call.request, ["id", "content"]);
    return call.announcements.create(call.viewer, requireId(body.id), requireContent(body.content));
  });

  route("PUT", "/items/:id/draft", "announcements.write", async (call) => {
    const body = await readBody(call.request, ["version", "content"]);
    return call.announcements.saveDraft(
      call.viewer,
      idOf(call),
      requireVersion(body.version),
      requireContent(body.content),
    );
  });

  route("POST", "/items/:id/discard", "announcements.write", async (call) => {
    const body = await readBody(call.request, ["version"]);
    return call.announcements.discardDraft(call.viewer, idOf(call), requireVersion(body.version));
  });

  route("POST", "/items/:id/duplicate", "announcements.write", async (call) => {
    const body = await readBody(call.request, ["id"]);
    return call.announcements.duplicate(call.viewer, idOf(call), requireId(body.id));
  });

  route("POST", "/items/:id/ready", "announcements.write", async (call) => {
    const body = await readBody(call.request, ["ready"]);
    if (typeof body.ready !== "boolean") {
      throw invalidRequest();
    }
    return call.announcements.markReady(call.viewer, idOf(call), body.ready);
  });

  route("POST", "/items/:id/publish", "announcements.publish", async (call) => {
    const body = await readBody(call.request, ["version"]);
    return show(call.announcements.publish(call.viewer, idOf(call), requireVersion(body.version)));
  });

  route("POST", "/items/:id/take-down", "announcements.publish", (call) =>
    show(call.announcements.takeDown(call.viewer, idOf(call))),
  );

  route("POST", "/items/:id/put-back", "announcements.publish", (call) =>
    show(call.announcements.putBack(call.viewer, idOf(call))),
  );

  // The body is the file itself. A decoder needs all of it, so it is read whole; Ekklesia counts it on
  // the way in and answers for one that turns out larger than this.
  route(
    "POST",
    "/pictures",
    "announcements.write",
    async ({ pictures, request }) => pictures.upload(new Uint8Array(await request.arrayBuffer())),
    { bodyMode: "streamed", maxBodyBytes: PICTURE_LIMITS.bytes },
  );
}
