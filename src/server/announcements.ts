import { randomUUID } from "node:crypto";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  type ModuleDrizzleDatabase,
  type ModuleDrizzleTransaction,
  moduleDrizzle,
} from "@ekklesia/module-database/drizzle";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import { items, revisions } from "../schema/tables.js";
import type { Announcement } from "../shared/announcement.js";
import { publishedStatus } from "../shared/announcement.js";
import { type AnnouncementContent, publishProblems, sameContent } from "../shared/content.js";
import { AnnouncementsError } from "./errors.js";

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
  /** Everything but the past ones, for the list. */
  list(viewer: Viewer): Promise<readonly Announcement[]>;
  past(
    viewer: Viewer,
    page: { readonly offset: number; readonly limit: number },
  ): Promise<{ readonly announcements: readonly Announcement[]; readonly total: number }>;
  countPast(today: string): Promise<number>;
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

/** Who is asking, as far as an answer depends on it, and what day it is for them. */
export interface Viewer {
  readonly maySeeDrafts: boolean;
  readonly today: string;
}

type Database = ModuleDrizzleDatabase | ModuleDrizzleTransaction;
type ItemRow = typeof items.$inferSelect;
type RevisionRow = typeof revisions.$inferSelect;

/** An announcement with the revisions that still matter. */
interface Stored {
  readonly item: ItemRow;
  readonly draft: RevisionRow | undefined;
  readonly published: RevisionRow | undefined;
}

function contentOf(row: RevisionRow): AnnouncementContent {
  return {
    link: row.link,
    message: row.message,
    showFrom: row.showFrom,
    showUntil: row.showUntil,
    title: row.title,
  };
}

/** Days and instants are both written so that text order is time order. */
function compare(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

function toAnnouncement(viewer: Viewer, stored: Stored): Announcement {
  const { draft, item, published } = stored;
  return {
    id: item.id,
    published: published === undefined ? null : contentOf(published),
    status:
      published === undefined
        ? "draft"
        : publishedStatus(published, item.takenDownAt !== null, viewer.today),
    takenDownAt: item.takenDownAt?.toISOString() ?? null,
    work: viewer.maySeeDrafts
      ? {
          draft: draft === undefined ? null : contentOf(draft),
          editedAt: item.editedAt.toISOString(),
          ready: item.readyAt !== null,
          version: item.version,
        }
      : null,
  };
}

export function createAnnouncements(
  executor: ModuleDatabaseExecutor,
  now: () => Date,
): Announcements {
  const database = moduleDrizzle(executor);

  async function withRevisions(source: Database, rows: readonly ItemRow[]): Promise<Stored[]> {
    if (rows.length === 0) {
      return [];
    }
    const found = await source
      .select()
      .from(revisions)
      .where(
        and(
          inArray(
            revisions.itemId,
            rows.map((row) => row.id),
          ),
          inArray(revisions.state, ["draft", "published"]),
        ),
      );
    const byItem = new Map<string, { draft?: RevisionRow; published?: RevisionRow }>();
    for (const revision of found) {
      const entry = byItem.get(revision.itemId) ?? {};
      entry[revision.state === "draft" ? "draft" : "published"] = revision;
      byItem.set(revision.itemId, entry);
    }
    return rows.flatMap((item) => {
      const entry = byItem.get(item.id);
      // Deleted between the two reads: there is nothing left to show.
      return entry === undefined ? [] : [{ draft: entry.draft, item, published: entry.published }];
    });
  }

  /** The announcement, held until the transaction ends, or a refusal that it is not there. */
  async function lock(transaction: ModuleDrizzleTransaction, id: string): Promise<Stored> {
    const rows = await transaction.select().from(items).where(eq(items.id, id)).for("update");
    const [stored] = await withRevisions(transaction, rows);
    if (stored === undefined) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_FOUND");
    }
    return stored;
  }

  async function lockAtVersion(
    transaction: ModuleDrizzleTransaction,
    viewer: Viewer,
    id: string,
    version: number,
  ): Promise<Stored> {
    const stored = await lock(transaction, id);
    if (stored.item.version !== version) {
      throw changed(viewer, stored);
    }
    return stored;
  }

  function changed(viewer: Viewer, stored: Stored): AnnouncementsError {
    return new AnnouncementsError("ANNOUNCEMENTS_CHANGED", {
      announcement: toAnnouncement(viewer, stored),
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
    const rows = await source.select().from(items).where(eq(items.id, id));
    const [stored] = await withRevisions(source, rows);
    // Someone who may not see drafts is told a draft is not there, not that they may not see it.
    if (stored === undefined || (stored.published === undefined && !viewer.maySeeDrafts)) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_FOUND");
    }
    return toAnnouncement(viewer, stored);
  }

  async function insertDraft(
    transaction: ModuleDrizzleTransaction,
    id: string,
    content: AnnouncementContent,
  ): Promise<boolean> {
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

  function refuseUnlessPublishable(content: AnnouncementContent, today: string): void {
    const problems = publishProblems(content, today);
    if (problems.length > 0) {
      throw new AnnouncementsError("ANNOUNCEMENTS_NOT_READY", { problems });
    }
  }

  const isPublished = eq(revisions.state, "published");
  /** Mirrors `publishedStatus` in SQL: down, or its last day is over. */
  const isPast = (today: string) =>
    or(isNotNull(items.takenDownAt), lt(revisions.showUntil, today));

  async function countPast(today: string): Promise<number> {
    const [row] = await database
      .select({ total: count() })
      .from(items)
      .innerJoin(revisions, and(eq(revisions.itemId, items.id), isPublished))
      .where(isPast(today));
    return row?.total ?? 0;
  }

  return {
    countPast,

    create(viewer, id, content) {
      return database.transaction(async (transaction) => {
        if (await insertDraft(transaction, id, content)) {
          return read(transaction, viewer, id);
        }
        // The same request again, because its first answer was lost: the announcement is there.
        const stored = await lock(transaction, id);
        if (stored.draft === undefined || !sameContent(contentOf(stored.draft), content)) {
          throw changed(viewer, stored);
        }
        return toAnnouncement(viewer, stored);
      });
    },

    discardDraft(viewer, id, version) {
      return database.transaction(async (transaction) => {
        const stored = await lockAtVersion(transaction, viewer, id, version);
        if (stored.published === undefined) {
          await transaction.delete(items).where(eq(items.id, id));
          return null;
        }
        if (stored.draft !== undefined) {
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
        if (source === undefined) {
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

    async list(viewer) {
      // An announcement that was never published has no last day and was never taken down.
      const rows = await database
        .select({ item: items })
        .from(items)
        .leftJoin(revisions, and(eq(revisions.itemId, items.id), isPublished))
        .where(
          and(
            isNull(items.takenDownAt),
            or(isNull(revisions.showUntil), gte(revisions.showUntil, viewer.today)),
          ),
        )
        .orderBy(asc(items.createdAt), asc(items.id));
      const announcements = (
        await withRevisions(
          database,
          rows.map((row) => row.item),
        )
      ).map((stored) => toAnnouncement(viewer, stored));
      const having = (status: Announcement["status"]) =>
        announcements.filter((announcement) => announcement.status === status);
      return [
        ...having("current"),
        ...having("scheduled").sort((left, right) =>
          compare(left.published?.showFrom ?? "", right.published?.showFrom ?? ""),
        ),
        ...(viewer.maySeeDrafts ? having("draft") : []).sort((left, right) =>
          compare(right.work?.editedAt ?? "", left.work?.editedAt ?? ""),
        ),
      ];
    },

    markReady(viewer, id, ready) {
      return database.transaction(async (transaction) => {
        const stored = await lock(transaction, id);
        if (ready) {
          if (stored.draft === undefined) {
            throw changed(viewer, stored);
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

    async past(viewer, page) {
      const [rows, total] = await Promise.all([
        database
          .select({ item: items })
          .from(items)
          .innerJoin(revisions, and(eq(revisions.itemId, items.id), isPublished))
          .where(isPast(viewer.today))
          .orderBy(
            // When it ended: the day after its last day, or when it was taken down if that was sooner.
            desc(sql`least(${items.takenDownAt}, (${revisions.showUntil} + 1)::timestamptz)`),
            asc(items.id),
          )
          .limit(page.limit)
          .offset(page.offset),
        countPast(viewer.today),
      ]);
      const stored = await withRevisions(
        database,
        rows.map((row) => row.item),
      );
      return { announcements: stored.map((entry) => toAnnouncement(viewer, entry)), total };
    },

    publish(viewer, id, version) {
      return database.transaction(async (transaction) => {
        const stored = await lockAtVersion(transaction, viewer, id, version);
        if (stored.draft === undefined) {
          throw changed(viewer, stored);
        }
        refuseUnlessPublishable(contentOf(stored.draft), viewer.today);
        if (stored.published !== undefined) {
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
        if (stored.published === undefined) {
          throw changed(viewer, stored);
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
        if (before !== undefined && sameContent(contentOf(before), content)) {
          return toAnnouncement(viewer, stored);
        }
        const backToPublished =
          published !== undefined && sameContent(contentOf(published), content);
        if (backToPublished && draft !== undefined) {
          // Typed back to what is already published: there is nothing left to publish.
          await transaction.delete(revisions).where(eq(revisions.id, draft.id));
        } else if (draft !== undefined) {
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
        if (stored.published === undefined) {
          throw changed(viewer, stored);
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
