import { randomUUID } from "node:crypto";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  type ModuleDrizzleDatabase,
  type ModuleDrizzleTransaction,
  moduleDrizzle,
} from "@ekklesia/module-database/drizzle";
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { items, pictures, revisions } from "../schema/tables.js";
import type { Announcement } from "../shared/announcement.js";
import { publishedStatus } from "../shared/announcement.js";
import { type AnnouncementContent, publishProblems, sameContent } from "../shared/content.js";
import { dayAfter, dayInZone } from "../shared/dates.js";
import { AnnouncementsError } from "./errors.js";
import type { Pictures } from "./pictures.js";

/**
 * Everything that can happen to an announcement, over this module's own tables
 * (docs/architecture/decisions/0001).
 *
 * Every change locks its announcement first, so two people acting at once are taken one after the
 * other, and the second is measured against what the first left behind. A change to what an
 * announcement says names the version it started from; when that is no longer the latest, nothing is
 * written and the refusal carries the announcement as it is now.
 */
export interface Announcements {
  /** Everything but the past ones, and how many of those there are. */
  list(
    viewer: Viewer,
  ): Promise<{ readonly announcements: readonly Announcement[]; readonly pastCount: number }>;
  /** The past ones, the last to end first. */
  past(
    viewer: Viewer,
    page: { readonly offset: number; readonly limit: number },
  ): Promise<{ readonly announcements: readonly Announcement[]; readonly total: number }>;
  find(viewer: Viewer, id: string): Promise<Announcement>;
  /** Starts a draft under an id the caller chose, so asking twice makes one announcement. */
  create(viewer: Viewer, id: string, content: AnnouncementContent): Promise<Announcement>;
  /** Copies what an announcement says into a new draft, without its dates. */
  duplicate(viewer: Viewer, id: string, copyId: string): Promise<Announcement>;
  saveDraft(
    viewer: Viewer,
    id: string,
    version: number,
    content: AnnouncementContent,
  ): Promise<Announcement>;
  /** Throws the unpublished words away. An announcement that was never published goes with them, and
   * the answer is then null. */
  discardDraft(viewer: Viewer, id: string, version: number): Promise<Announcement | null>;
  markReady(viewer: Viewer, id: string, ready: boolean): Promise<Announcement>;
  publish(viewer: Viewer, id: string, version: number): Promise<Announcement>;
  takeDown(viewer: Viewer, id: string): Promise<Announcement>;
  /** Puts back what was taken down, exactly as it was published. */
  putBack(viewer: Viewer, id: string): Promise<Announcement>;
}

/** Who is asking, as far as an answer depends on it, and the church's day and time zone. */
export interface Viewer {
  readonly maySeeDrafts: boolean;
  readonly today: string;
  readonly timeZone: string;
}

type Database = ModuleDrizzleDatabase | ModuleDrizzleTransaction;
type ItemRow = typeof items.$inferSelect;
type RevisionRow = typeof revisions.$inferSelect;

/** An announcement with the revisions that still matter. */
interface Stored {
  readonly item: ItemRow;
  readonly draft: RevisionRow | null;
  readonly published: RevisionRow | null;
}

const draft = alias(revisions, "draft");
const published = alias(revisions, "published");

function contentOf(row: RevisionRow): AnnouncementContent {
  return {
    layout: row.layout,
    link: row.link,
    message: row.message,
    pictureId: row.pictureId,
    showFrom: row.showFrom,
    showUntil: row.showUntil,
    title: row.title,
  };
}

/** Days and instants are both written so that text order is time order. */
function compare(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * When a past announcement ended, as text whose order is time order: the church's day, then the moment
 * in it. One that ran out ended as the day after its last one began, before anything taken down on it.
 */
function endOf(
  end: { readonly showUntil: string | null; readonly takenDownAt: Date | null },
  timeZone: string,
): string {
  const ranOut = end.showUntil === null ? undefined : dayAfter(end.showUntil);
  if (end.takenDownAt !== null) {
    const day = dayInZone(end.takenDownAt, timeZone);
    if (ranOut === undefined || day < ranOut) {
      return `${day} ${end.takenDownAt.toISOString()}`;
    }
  }
  return ranOut ?? "";
}

export function createAnnouncements(
  executor: ModuleDatabaseExecutor,
  shelf: Pick<Pictures, "address">,
  now: () => Date,
): Announcements {
  const database = moduleDrizzle(executor);
  // Every statement in one of these sees the same moment, however many people are saving meanwhile.
  const snapshot = moduleDrizzle({
    ...executor,
    transaction: (run) =>
      executor.transaction(run, { isolation: "repeatable read", readOnly: true }),
  });

  async function toAnnouncement(viewer: Viewer, stored: Stored): Promise<Announcement> {
    const { item } = stored;
    const published = stored.published === null ? null : contentOf(stored.published);
    const draft = stored.draft === null || !viewer.maySeeDrafts ? null : contentOf(stored.draft);
    const shown = new Set([published?.pictureId, draft?.pictureId]);
    return {
      id: item.id,
      pictures: await Promise.all(
        [...shown].flatMap((id) => (id == null ? [] : shelf.address(id))),
      ),
      published,
      status:
        published === null
          ? "draft"
          : publishedStatus(published, item.takenDownAt !== null, viewer.today),
      takenDownAt: item.takenDownAt?.toISOString() ?? null,
      work: viewer.maySeeDrafts
        ? {
            draft,
            editedAt: item.editedAt.toISOString(),
            ready: item.readyAt !== null,
            version: item.version,
          }
        : null,
    };
  }

  /** Announcements with their revisions, in one statement: what an announcement says and its version
   * always belong together. */
  function withRevisions(source: Database) {
    return source
      .select({ draft, item: items, published })
      .from(items)
      .leftJoin(draft, and(eq(draft.itemId, items.id), eq(draft.state, "draft")))
      .leftJoin(published, and(eq(published.itemId, items.id), eq(published.state, "published")));
  }

  /** The announcement, held until the transaction ends, or a refusal that it is not there. */
  async function lock(transaction: ModuleDrizzleTransaction, id: string): Promise<Stored> {
    // Two statements: the second one sees what whoever held the lock before left behind. It may also see
    // an announcement that was only just created, which the first one did not find and so does not hold.
    const held = await transaction
      .select({ id: items.id })
      .from(items)
      .where(eq(items.id, id))
      .for("update");
    const [found] =
      held.length === 0 ? [] : await withRevisions(transaction).where(eq(items.id, id));
    if (found === undefined) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_FOUND");
    }
    return found;
  }

  async function lockAtVersion(
    transaction: ModuleDrizzleTransaction,
    viewer: Viewer,
    id: string,
    version: number,
  ): Promise<Stored> {
    const stored = await lock(transaction, id);
    if (stored.item.version !== version) {
      throw await changed(viewer, stored);
    }
    return stored;
  }

  async function changed(viewer: Viewer, stored: Stored): Promise<AnnouncementsError> {
    return new AnnouncementsError("ANNOUNCEMENTS_CHANGED", {
      announcement: await toAnnouncement(viewer, stored),
    });
  }

  async function updateItem(
    transaction: ModuleDrizzleTransaction,
    id: string,
    values: Partial<Omit<ItemRow, "id" | "createdAt">>,
  ): Promise<void> {
    await transaction.update(items).set(values).where(eq(items.id, id));
  }

  async function read(source: Database, viewer: Viewer, id: string): Promise<Announcement> {
    const [found] = await withRevisions(source).where(eq(items.id, id));
    // Someone who may not see drafts is told a draft is not there, not that they may not see it.
    if (found === undefined || (found.published === null && !viewer.maySeeDrafts)) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_FOUND");
    }
    return toAnnouncement(viewer, found);
  }

  async function insertDraft(
    transaction: ModuleDrizzleTransaction,
    id: string,
    content: AnnouncementContent,
  ): Promise<boolean> {
    await holdPicture(transaction, content);
    const at = now();
    const inserted = await transaction
      .insert(items)
      .values({ createdAt: at, editedAt: at, id })
      .onConflictDoNothing()
      .returning({ id: items.id });
    if (inserted.length === 0) {
      return false;
    }
    await transaction
      .insert(revisions)
      .values({ ...content, id: randomUUID(), itemId: id, state: "draft" });
    return true;
  }

  /** Holds the picture some words show until the transaction ends, so it cannot be cleared away now. */
  async function holdPicture(
    transaction: ModuleDrizzleTransaction,
    { pictureId }: AnnouncementContent,
  ): Promise<void> {
    if (pictureId !== null) {
      const found = await transaction
        .select({ id: pictures.id })
        .from(pictures)
        .where(and(eq(pictures.id, pictureId), eq(pictures.state, "ready")))
        .for("key share");
      if (found.length === 0) {
        throw new AnnouncementsError("ANNOUNCEMENTS_INVALID_REQUEST");
      }
    }
  }

  /** Notes when a draft let go of its picture, which is kept for a while from then on. */
  async function releasePicture(
    transaction: ModuleDrizzleTransaction,
    draft: RevisionRow | null,
  ): Promise<void> {
    if (draft !== null && draft.pictureId !== null) {
      await transaction
        .update(pictures)
        .set({ usedAt: now() })
        .where(eq(pictures.id, draft.pictureId));
    }
  }

  function refuseUnlessPublishable(content: AnnouncementContent, today: string): void {
    const problems = publishProblems(content, today);
    if (problems.length > 0) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_READY", { problems });
    }
  }

  /** Mirrors `publishedStatus` in SQL: down, or its last day is over. */
  const isPast = (today: string) =>
    or(isNotNull(items.takenDownAt), lt(published.showUntil, today));

  return {
    create(viewer, id, content) {
      return database.transaction(async (transaction) => {
        if (await insertDraft(transaction, id, content)) {
          return read(transaction, viewer, id);
        }
        // The same request again, because its first answer was lost: the announcement is there.
        const stored = await lock(transaction, id);
        if (stored.draft === null || !sameContent(contentOf(stored.draft), content)) {
          throw await changed(viewer, stored);
        }
        return toAnnouncement(viewer, stored);
      });
    },

    discardDraft(viewer, id, version) {
      return database.transaction(async (transaction) => {
        const stored = await lockAtVersion(transaction, viewer, id, version);
        await releasePicture(transaction, stored.draft);
        if (stored.published === null) {
          await transaction.delete(items).where(eq(items.id, id));
          return null;
        }
        if (stored.draft !== null) {
          await transaction.delete(revisions).where(eq(revisions.id, stored.draft.id));
          await updateItem(transaction, id, {
            editedAt: now(),
            readyAt: null,
            version: version + 1,
          });
        }
        return read(transaction, viewer, id);
      });
    },

    duplicate(viewer, id, copyId) {
      return database.transaction(async (transaction) => {
        const stored = await lock(transaction, id);
        const source = stored.draft ?? stored.published;
        if (source === null) {
          throw new AnnouncementsError("ANNOUNCEMENTS_NOT_FOUND");
        }
        // A second request for the same copy finds the first one, whatever has been typed in it since.
        await insertDraft(transaction, copyId, {
          ...contentOf(source),
          showFrom: null,
          showUntil: null,
        });
        return read(transaction, viewer, copyId);
      });
    },

    find(viewer, id) {
      return read(database, viewer, id);
    },

    list(viewer) {
      return snapshot.transaction(async (transaction) => {
        // An announcement that was never published has no last day and was never taken down.
        const rows = await withRevisions(transaction)
          .where(
            and(
              isNull(items.takenDownAt),
              or(isNull(published.showUntil), gte(published.showUntil, viewer.today)),
            ),
          )
          .orderBy(asc(items.createdAt), asc(items.id));
        const [past] = await transaction
          .select({ total: count() })
          .from(items)
          .innerJoin(
            published,
            and(eq(published.itemId, items.id), eq(published.state, "published")),
          )
          .where(isPast(viewer.today));
        const found = await Promise.all(rows.map((row) => toAnnouncement(viewer, row)));
        const having = (status: Announcement["status"]) =>
          found.filter((announcement) => announcement.status === status);
        return {
          announcements: [
            ...having("current"),
            ...having("scheduled").sort((left, right) =>
              compare(left.published?.showFrom ?? "", right.published?.showFrom ?? ""),
            ),
            ...(viewer.maySeeDrafts ? having("draft") : []).sort((left, right) =>
              compare(right.work?.editedAt ?? "", left.work?.editedAt ?? ""),
            ),
          ],
          pastCount: past?.total ?? 0,
        };
      });
    },

    markReady(viewer, id, ready) {
      return database.transaction(async (transaction) => {
        const stored = await lock(transaction, id);
        if (ready) {
          if (stored.draft === null) {
            throw await changed(viewer, stored);
          }
          refuseUnlessPublishable(contentOf(stored.draft), viewer.today);
        }
        // Not a change to what it says, so someone typing in it meanwhile is not interrupted.
        await updateItem(transaction, id, {
          readyAt: ready ? (stored.item.readyAt ?? now()) : null,
        });
        return read(transaction, viewer, id);
      });
    },

    past(viewer, page) {
      return snapshot.transaction(async (transaction) => {
        // Put in order here and not by PostgreSQL. An announcement can end at the church's midnight,
        // and the two do not agree on every time zone's name: to PostgreSQL "+05:00" is five hours
        // west of London. Only the few columns the order depends on are read for all of them.
        const ended = await transaction
          .select({
            id: items.id,
            showUntil: published.showUntil,
            takenDownAt: items.takenDownAt,
          })
          .from(items)
          .innerJoin(
            published,
            and(eq(published.itemId, items.id), eq(published.state, "published")),
          )
          .where(isPast(viewer.today));
        const ids = ended
          .map(({ id, ...end }) => ({ id, end: endOf(end, viewer.timeZone) }))
          .sort((left, right) => compare(right.end, left.end) || compare(left.id, right.id))
          .slice(page.offset, page.offset + page.limit)
          .map(({ id }) => id);
        const rows =
          ids.length === 0 ? [] : await withRevisions(transaction).where(inArray(items.id, ids));
        const read = await Promise.all(rows.map((row) => toAnnouncement(viewer, row)));
        const found = new Map(read.map((announcement) => [announcement.id, announcement]));
        return { announcements: ids.flatMap((id) => found.get(id) ?? []), total: ended.length };
      });
    },

    publish(viewer, id, version) {
      return database.transaction(async (transaction) => {
        const stored = await lockAtVersion(transaction, viewer, id, version);
        if (stored.draft === null) {
          throw await changed(viewer, stored);
        }
        refuseUnlessPublishable(contentOf(stored.draft), viewer.today);
        if (stored.published !== null) {
          await transaction
            .update(revisions)
            .set({ state: "replaced" })
            .where(eq(revisions.id, stored.published.id));
        }
        await transaction
          .update(revisions)
          .set({ publishedAt: now(), state: "published" })
          .where(eq(revisions.id, stored.draft.id));
        await updateItem(transaction, id, {
          readyAt: null,
          takenDownAt: null,
          version: version + 1,
        });
        return read(transaction, viewer, id);
      });
    },

    putBack(viewer, id) {
      return database.transaction(async (transaction) => {
        const stored = await lock(transaction, id);
        if (stored.published === null) {
          throw await changed(viewer, stored);
        }
        if (stored.item.takenDownAt !== null) {
          refuseUnlessPublishable(contentOf(stored.published), viewer.today);
          await updateItem(transaction, id, { takenDownAt: null });
        }
        return read(transaction, viewer, id);
      });
    },

    saveDraft(viewer, id, version, content) {
      return database.transaction(async (transaction) => {
        const stored = await lockAtVersion(transaction, viewer, id, version);
        const { draft, published } = stored;
        const before = draft ?? published;
        if (before !== null && sameContent(contentOf(before), content)) {
          return toAnnouncement(viewer, stored);
        }
        await holdPicture(transaction, content);
        if (draft?.pictureId !== content.pictureId) {
          await releasePicture(transaction, draft);
        }
        const backToPublished = published !== null && sameContent(contentOf(published), content);
        if (backToPublished && draft !== null) {
          // Typed back to what is already published: there is nothing left to publish.
          await transaction.delete(revisions).where(eq(revisions.id, draft.id));
        } else if (draft !== null) {
          await transaction.update(revisions).set(content).where(eq(revisions.id, draft.id));
        } else {
          await transaction
            .insert(revisions)
            .values({ ...content, id: randomUUID(), itemId: id, state: "draft" });
        }
        await updateItem(transaction, id, {
          editedAt: now(),
          version: version + 1,
          ...(backToPublished ? { readyAt: null } : {}),
        });
        return read(transaction, viewer, id);
      });
    },

    takeDown(viewer, id) {
      return database.transaction(async (transaction) => {
        const stored = await lock(transaction, id);
        if (stored.published === null) {
          throw await changed(viewer, stored);
        }
        // Already past: it is off the screens, and when it ended stays true.
        if (
          publishedStatus(stored.published, stored.item.takenDownAt !== null, viewer.today) !==
          "past"
        ) {
          await updateItem(transaction, id, { takenDownAt: now() });
        }
        return read(transaction, viewer, id);
      });
    },
  };
}
