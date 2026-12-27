import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTableCreator,
  primaryKey,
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
 * A picture someone uploaded. Its files never change: another picture is another row. The row is there
 * before the files are, so a file is never left behind that nothing here knows of.
 */
export const pictures = moduleTable(
  "pictures",
  {
    id: uuid("id").primaryKey(),
    /** An announcement can only be given one that is `ready`: `uploading` has not all of its files yet, and
     * `deleting` may already have lost some. */
    state: text("state", { enum: ["uploading", "ready", "deleting"] }).notNull(),
    /** What the uploaded file is, which its name in storage ends with. */
    format: text("format", { enum: ["jpg", "png", "webp"] }).notNull(),
    /** The size of the one screens show, not of the file that was uploaded. */
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** When it was uploaded or, later, when an announcement let go of it. One that no announcement has is
     * kept for a while after that, so changing one's mind brings it back. */
    usedAt: instant("used_at").notNull(),
  },
  (table) => [
    check(
      "announcements_pictures_state_check",
      sql`${table.state} in ('uploading', 'ready', 'deleting')`,
    ),
  ],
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
    pictureId: uuid("picture_id").references(() => pictures.id),
    layout: text("layout", { enum: ["beside", "fill"] })
      .notNull()
      .default("beside"),
    link: text("link").notNull(),
    showFrom: date("show_from", { mode: "string" }),
    showUntil: date("show_until", { mode: "string" }),
    publishedAt: instant("published_at"),
  },
  (table) => [
    index("announcements_revisions_item_idx").on(table.itemId),
    index("announcements_revisions_picture_idx").on(table.pictureId),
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
    check("announcements_revisions_layout_check", sql`${table.layout} in ('beside', 'fill')`),
    check(
      "announcements_revisions_published_check",
      sql`(${table.state} = 'draft') = (${table.publishedAt} is null)`,
    ),
  ],
);

/**
 * Whose turn it was last in each rotation on screens. Kept as a place in the round and not as the
 * announcement that had it, so the round goes on from there when that one is gone.
 */
export const turns = moduleTable(
  "turns",
  {
    /** Which rotation, in Signage's words. They mean nothing here. */
    selectionScopeId: text("selection_scope_id").notNull(),
    channelGroupId: text("channel_group_id").notNull(),
    /** The place itself: an announcement's `created_at` and `id`. Null until one was shown. */
    lastCreatedAt: instant("last_created_at"),
    lastItemId: uuid("last_item_id"),
  },
  (table) => [primaryKey({ columns: [table.selectionScopeId, table.channelGroupId] })],
);
