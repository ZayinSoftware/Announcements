import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  type ModuleDrizzleDatabase,
  type ModuleDrizzleTransaction,
  moduleDrizzle,
} from "@ekklesia/module-database/drizzle";
import { and, asc, eq, gt, gte, isNull, lte, or, type SQL } from "drizzle-orm";
import { items, revisions, turns } from "../schema/tables.js";
import { dayInZone, endOfDay } from "../shared/dates.js";
import type { ScreenWords } from "../shared/screen.js";

/**
 * Whose turn it is on the screens (docs/architecture/decisions/0004). Every announcement that is current
 * gets one turn a round, in the order the list shows them.
 */
export interface Rotation {
  /** Takes the next turn in a rotation. Null when nothing is current. */
  next(rotation: RotationKey, at: Date): Promise<ScreenSlide | null>;
  /** An announcement as a screen may show it at a moment, or null when it may not. */
  find(id: string, at: Date): Promise<ScreenSlide | null>;
  /** Whether a screen has ever asked for an announcement. */
  everUsed(): Promise<boolean>;
}

/**
 * One rotation in one group of screens. Two groups can play the same timeline, each at its own pace, and
 * both have to come past every announcement.
 */
export interface RotationKey {
  readonly selectionScopeId: string;
  readonly channelGroupId: string;
}

export interface ScreenSlide {
  readonly id: string;
  /** What was published. It never changes: other words are another revision. */
  readonly revision: string;
  readonly words: ScreenWords;
  /** The moment it may no longer be shown, or null for "until someone takes it down". */
  readonly until: Date | null;
}

type Found = {
  readonly item: typeof items.$inferSelect;
  readonly revision: typeof revisions.$inferSelect;
};

export function createRotation(executor: ModuleDatabaseExecutor, timeZone: string): Rotation {
  const database = moduleDrizzle(executor);

  /** The first of the announcements that are current at a moment and also match. Mirrors
   * `publishedStatus` in SQL. */
  async function firstCurrent(
    source: ModuleDrizzleDatabase | ModuleDrizzleTransaction,
    at: Date,
    matching?: SQL,
  ): Promise<Found | undefined> {
    const today = dayInZone(at, timeZone);
    const [found] = await source
      .select({ item: items, revision: revisions })
      .from(items)
      .innerJoin(revisions, and(eq(revisions.itemId, items.id), eq(revisions.state, "published")))
      .where(
        and(
          isNull(items.takenDownAt),
          or(isNull(revisions.showFrom), lte(revisions.showFrom, today)),
          or(isNull(revisions.showUntil), gte(revisions.showUntil, today)),
          matching,
        ),
      )
      .orderBy(asc(items.createdAt), asc(items.id))
      .limit(1);
    return found;
  }

  function slideOf({ item, revision }: Found): ScreenSlide {
    const { showUntil } = revision;
    // Whoever writes the year 9999 means for ever, and the end of that year has no date to write.
    const until =
      showUntil === null || showUntil.startsWith("9999") ? null : endOfDay(showUntil, timeZone);
    return {
      id: item.id,
      revision: revision.id,
      until,
      words: { link: revision.link, message: revision.message, title: revision.title },
    };
  }

  return {
    async everUsed() {
      const found = await database.select({ id: turns.selectionScopeId }).from(turns).limit(1);
      return found.length > 0;
    },

    async find(id, at) {
      const found = await firstCurrent(database, at, eq(items.id, id));
      return found === undefined ? null : slideOf(found);
    },

    next(rotation, at) {
      const here = and(
        eq(turns.selectionScopeId, rotation.selectionScopeId),
        eq(turns.channelGroupId, rotation.channelGroupId),
      );
      return database.transaction(async (transaction) => {
        // The row is also what says that screens use announcements, so it is there from the first time
        // they ask, whether there is anything to show or not.
        await transaction.insert(turns).values(rotation).onConflictDoNothing();
        const [last] = await transaction.select().from(turns).where(here).for("update");
        const { lastCreatedAt = null, lastItemId = null } = last ?? {};
        const afterLast =
          lastCreatedAt === null || lastItemId === null
            ? undefined
            : or(
                gt(items.createdAt, lastCreatedAt),
                and(eq(items.createdAt, lastCreatedAt), gt(items.id, lastItemId)),
              );
        const found =
          (afterLast && (await firstCurrent(transaction, at, afterLast))) ??
          (await firstCurrent(transaction, at));
        if (found === undefined) {
          return null;
        }
        await transaction
          .update(turns)
          .set({ lastCreatedAt: found.item.createdAt, lastItemId: found.item.id })
          .where(here);
        return slideOf(found);
      });
    },
  };
}
