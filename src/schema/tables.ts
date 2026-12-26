import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTableCreator,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * This module's own tables (docs/architecture/decisions/0001).
 *
 * Only Drizzle declarations live here, so the migration generator can load this file without running
 * any Ekklesia package. `./index.ts` derives the metadata Ekklesia reads from the same objects.
 */
const moduleTable = pgTableCreator((localName) => `announcements_${localName}`);

const instant = (name: string) => timestamp(name, { mode: "date", withTimezone: true });

/** One announcement. What it says is in its revisions. */
export const items = moduleTable(
  "items",
  {
    id: uuid("id").primaryKey(),
    /** Counts every change to what it says, published or not. A change names the version it started
     * from. */
    version: integer("version").notNull().default(1),
    /** A writer's mark that the draft is ready for someone to publish. */
    readyAt: instant("ready_at"),
    takenDownAt: instant("taken_down_at"),
    /** Also its place in the round on screens, which is why it never changes. */
    createdAt: instant("created_at").notNull(),
    editedAt: instant("edited_at").notNull(),
  },
  (table) => [index("announcements_items_order_idx").on(table.createdAt, table.id)],
);

/**
 * What an announcement says and when it shows. At most one revision of an announcement is its draft
 * and at most one is published, which the two partial indexes hold. A draft changes as people work on
 * it. Once published, a revision's words and dates never change: a later publication replaces it.
 */
export const revisions = moduleTable(
  "revisions",
  {
    id: uuid("id").primaryKey(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    state: text("state", { enum: ["draft", "published", "replaced"] }).notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    link: text("link").notNull(),
    showFrom: date("show_from", { mode: "string" }),
    showUntil: date("show_until", { mode: "string" }),
    publishedAt: instant("published_at"),
  },
  (table) => [
    index("announcements_revisions_item_idx").on(table.itemId),
    uniqueIndex("announcements_revisions_draft_key")
      .on(table.itemId)
      .where(sql`${table.state} = 'draft'`),
    uniqueIndex("announcements_revisions_published_key")
      .on(table.itemId)
      .where(sql`${table.state} = 'published'`),
    check(
      "announcements_revisions_state_check",
      sql`${table.state} in ('draft', 'published', 'replaced')`,
    ),
    check(
      "announcements_revisions_published_check",
      sql`(${table.state} = 'draft') = (${table.publishedAt} is null)`,
    ),
  ],
);
