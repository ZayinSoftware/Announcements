import { randomUUID } from "node:crypto";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import { type ModuleDrizzleTransaction, moduleDrizzle } from "@ekklesia/module-database/drizzle";
import type { ModuleStorageBucket } from "@ekklesia/module-sdk";
import { and, eq, lt, notExists, or, type SQL } from "drizzle-orm";
import sharp from "sharp";
import { pictures, revisions } from "../schema/tables.js";
import type { Picture } from "../shared/announcement.js";
import { PICTURE_LIMITS } from "../shared/content.js";
import { AnnouncementsError } from "./errors.js";

/** The storage this module declares in its manifest. */
export const PICTURE_BUCKET = "pictures";

/** How long a picture that no announcement has is kept. */
const KEEP_UNUSED = 7 * 86_400_000;
/** How many of those one upload clears away. */
const CLEAR_AT_ONCE = 10;

/** Pictures only ever get smaller, and never lose an edge: which part of one shows depends on where the
 * slide puts it. */
const SCREEN = { box: 1920, quality: 82 };
const THUMBNAIL = { box: 640, quality: 72 };

type Format = (typeof pictures.$inferSelect)["format"];

/**
 * The pictures in announcements (docs/architecture/decisions/0003): the file someone uploaded, exactly
 * as it was, and the two smaller ones that are shown. Its files never change once it is there.
 */
export interface Pictures {
  /** Stores a new picture. What the file is comes from its bytes, not from what it says it is. */
  upload(file: Uint8Array): Promise<Picture>;
  /** Where a browser finds a picture, for whoever may see the words it belongs to. */
  address(id: string): Promise<Picture>;
}

const originalKey = (id: string, format: Format) => `${id}/original.${format}`;
const screenKey = (id: string) => `${id}/screen.webp`;
const thumbnailKey = (id: string) => `${id}/thumbnail.webp`;

/** Only these three ever reach the decoder. */
function formatOf(file: Uint8Array): Format | undefined {
  const starts = Buffer.from(file.buffer, file.byteOffset, Math.min(file.byteLength, 12));
  if (starts.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return "jpg";
  }
  if (starts.subarray(0, 8).equals(Buffer.from("\u0089PNG\r\n\u001a\n", "latin1"))) {
    return "png";
  }
  return starts.toString("latin1", 0, 4) === "RIFF" && starts.toString("latin1", 8, 12) === "WEBP"
    ? "webp"
    : undefined;
}

interface Prepared {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/**
 * A smaller copy the right way up, as WebP. Nothing else the file says about itself is carried over,
 * such as where a photo was taken. What was see-through stays so, and shows the slide behind it. A
 * moving picture becomes its first moment.
 */
async function smaller(
  file: Uint8Array,
  { box, quality }: { readonly box: number; readonly quality: number },
): Promise<Prepared> {
  const { data, info } = await sharp(file, {
    failOn: "error",
    limitInputPixels: PICTURE_LIMITS.pixels,
  })
    .autoOrient()
    .resize({ fit: "inside", height: box, width: box, withoutEnlargement: true })
    .webp({ quality })
    .toBuffer({ resolveWithObject: true });
  return { data, height: info.height, width: info.width };
}

async function prepare(
  file: Uint8Array,
): Promise<{ readonly format: Format; readonly screen: Prepared; readonly thumbnail: Prepared }> {
  const format = formatOf(file);
  if (format === undefined) {
    throw new AnnouncementsError("ANNOUNCEMENTS_PICTURE_UNUSABLE");
  }
  try {
    // Only what the file says at its start is read here, so asking costs nothing.
    const { height, width } = await sharp(file, { limitInputPixels: false }).metadata();
    if (width * height > PICTURE_LIMITS.pixels) {
      throw new AnnouncementsError("ANNOUNCEMENTS_PICTURE_TOO_LARGE");
    }
    const screen = await smaller(file, SCREEN);
    return { format, screen, thumbnail: await smaller(screen.data, THUMBNAIL) };
  } catch (error) {
    // The decoder's own words are about its insides, and stay here.
    throw error instanceof AnnouncementsError
      ? error
      : new AnnouncementsError("ANNOUNCEMENTS_PICTURE_UNUSABLE");
  }
}

export function createPictures(
  executor: ModuleDatabaseExecutor,
  bucket: ModuleStorageBucket,
  now: () => Date,
): Pictures {
  const database = moduleDrizzle(executor);

  /** The pictures to clear away: let go of long enough ago and in no announcement, or begun before. */
  const leftOver = (source: Pick<ModuleDrizzleTransaction, "select">) =>
    or(
      eq(pictures.state, "deleting"),
      and(
        lt(pictures.usedAt, new Date(now().getTime() - KEEP_UNUSED)),
        notExists(
          source
            .select({ id: revisions.id })
            .from(revisions)
            .where(eq(revisions.pictureId, pictures.id)),
        ),
      ),
    );

  /**
   * Removes a picture, if it still is what `which` says once nobody else holds its row. A removed file
   * does not come back, so the row says `deleting` for good before the first one goes, and is there until
   * the last one has: when storage does not answer, a later upload goes on with it.
   */
  async function remove(
    id: string,
    which: (source: ModuleDrizzleTransaction) => SQL | undefined,
  ): Promise<void> {
    const removing = await database.transaction(async (transaction) => {
      // Locked first and asked second. The question then sees the announcement of whoever held the row.
      await transaction
        .select({ id: pictures.id })
        .from(pictures)
        .where(eq(pictures.id, id))
        .for("update");
      const [picture] = await transaction
        .update(pictures)
        .set({ state: "deleting" })
        .where(and(eq(pictures.id, id), which(transaction)))
        .returning({ format: pictures.format });
      return picture;
    });
    if (removing !== undefined) {
      await Promise.all(
        [originalKey(id, removing.format), screenKey(id), thumbnailKey(id)].map((key) =>
          bucket.delete(key),
        ),
      );
      await database.delete(pictures).where(eq(pictures.id, id));
    }
  }

  async function clearLeftOver(): Promise<void> {
    const found = await database
      .select({ id: pictures.id })
      .from(pictures)
      .where(leftOver(database))
      .limit(CLEAR_AT_ONCE);
    for (const { id } of found) {
      await remove(id, leftOver);
    }
  }

  async function address(id: string): Promise<Picture> {
    const [screen, thumbnail] = await Promise.all([
      bucket.createReadUrl(screenKey(id)),
      bucket.createReadUrl(thumbnailKey(id)),
    ]);
    const expiresAt = Math.min(screen.expiresAt.getTime(), thumbnail.expiresAt.getTime());
    return {
      id,
      screenUrl: screen.url,
      thumbnailUrl: thumbnail.url,
      validFor: Math.floor((expiresAt - now().getTime()) / 1000),
    };
  }

  return {
    address,

    async upload(file) {
      const { format, screen, thumbnail } = await prepare(file);
      const id = randomUUID();
      // The row first: whatever happens to the files after it, there is something that knows of them,
      // and a picture whose files did not all arrive is one nobody was ever told about.
      await database.insert(pictures).values({
        format,
        height: screen.height,
        id,
        state: "uploading",
        usedAt: now(),
        width: screen.width,
      });
      try {
        await bucket.put(originalKey(id, format), file, {
          contentType: format === "jpg" ? "image/jpeg" : `image/${format}`,
        });
        await bucket.put(screenKey(id), screen.data, { contentType: "image/webp" });
        await bucket.put(thumbnailKey(id), thumbnail.data, { contentType: "image/webp" });
        await database
          .update(pictures)
          .set({ state: "ready" })
          .where(and(eq(pictures.id, id), eq(pictures.state, "uploading")));
      } catch (error) {
        await remove(id, () => eq(pictures.state, "uploading")).catch(() => undefined);
        throw error;
      }
      // Not this person's concern when it does not work.
      await clearLeftOver().catch(() => undefined);
      return address(id);
    },
  };
}
