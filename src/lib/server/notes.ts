import { and, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, notes } from "@/db/schema";
import { ApiError } from "@/lib/api";
import {
  collectNoteImageIds,
  collectNoteMarkdownImageIds,
} from "@/lib/note-document";
import type { NoteDocument, NoteFormat } from "@/lib/types";
import { assertBoardWritable } from "./queries";
import { pruneBoardCache } from "./image-cache";
import { validateNoteEmbeddedImages } from "./image-data";
import { imageIdsReferencedElsewhere } from "./image-references";
import {
  premiumImageClient,
  removeSceneImages,
  type SceneImageStorage,
} from "./images";

/**
 * Maximum serialized BlockNote document size. Premium notes store only image
 * URL references, so this cap is generous; the free local workspace keeps
 * embedded data-URL images under the same limit. This mirrors the whiteboard
 * scene cap so a sync cycle can never push an oversized entity.
 */
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;

/** Resolve a note board owned by the caller, or throw 404. */
export async function requireNoteBoard(
  database: AppDatabase,
  boardId: string,
  ownerId: string,
) {
  const [row] = await database
    .select({ board: boards })
    .from(boards)
    .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Space not found.", 404);
  if (row.board.type !== "note") {
    throw new ApiError("This space is not a note.", 400);
  }
  return row.board;
}

export async function getNoteDocument(
  boardId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<NoteDocument> {
  await requireNoteBoard(database, boardId, ownerId);
  const [row] = await database
    .select()
    .from(notes)
    .where(eq(notes.boardId, boardId))
    .limit(1);

  // A note row is created with the board, but be defensive: a board that
  // predates its document row reads as an empty document.
  if (!row) {
    return {
      boardId,
      document: "[]",
      format: "rich",
      markdown: null,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    boardId: row.boardId,
    document: row.document,
    format: noteFormatOf(row.format),
    markdown: row.markdown,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The stored format value mapped onto the public union. */
function noteFormatOf(stored: string): NoteFormat {
  return stored === "markdown" ? "markdown" : "rich";
}

/**
 * A content write for a note. Rich saves replace the BlockNote document (and
 * drop any markdown snapshot, whose content has been imported back); markdown
 * saves write only the raw source column and leave the rich document
 * byte-for-byte untouched so enabling Markdown mode can never overwrite
 * existing note content.
 */
export interface NoteContentInput {
  format: NoteFormat;
  /** The BlockNote document JSON, for rich saves. */
  document?: string | null;
  /** The raw markdown source, for markdown saves. */
  markdown?: string | null;
}

export async function saveNoteDocument(
  boardId: string,
  document: string,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<NoteDocument> {
  return saveNoteContent(
    boardId,
    { format: "rich", document },
    ownerId,
    database,
    images,
  );
}

/**
 * Persist a note's content for its format. Markdown mode is a non-destructive
 * enhancement: a markdown save never touches the `document` column, and a
 * rich save simply drops the markdown snapshot its content was imported from.
 */
export async function saveNoteContent(
  boardId: string,
  input: NoteContentInput,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<NoteDocument> {
  await requireNoteBoard(database, boardId, ownerId);
  // Rejects mutations while the owning project is archived.
  await assertBoardWritable(database, boardId, ownerId);

  const format = noteFormatOf(input.format ?? "rich");

  const [existing] = await database
    .select({ document: notes.document, markdown: notes.markdown })
    .from(notes)
    .where(eq(notes.boardId, boardId))
    .limit(1);

  let nextDocument = existing?.document ?? "[]";
  let nextMarkdown: string | null = existing?.markdown ?? null;

  if (format === "markdown") {
    if (typeof input.markdown !== "string") {
      throw new ApiError("Missing markdown content.", 400);
    }
    // The rich document is left exactly as stored: enabling or editing
    // markdown never converts the existing note content.
    nextMarkdown = input.markdown;
    await assertNoteSize(nextMarkdown);
  } else {
    const document = typeof input.document === "string" ? input.document : "[]";
    validateNoteEmbeddedImages(document);
    await assertNoteSize(document);
    nextDocument = document;
    // A rich save replaces the content the markdown source was imported
    // from, so the stale snapshot is dropped.
    nextMarkdown = null;
  }

  const now = new Date();
  await database
    .insert(notes)
    .values({
      boardId,
      document: nextDocument,
      markdown: nextMarkdown,
      format,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: notes.boardId,
      set: { document: nextDocument, markdown: nextMarkdown, format, updatedAt: now },
    });

  // Cache rows for images that no longer exist in the content are stale.
  const nextImageIds = new Set(collectNoteImageIds(nextDocument));
  for (const id of collectNoteMarkdownImageIds(nextMarkdown)) {
    nextImageIds.add(id);
  }
  await pruneBoardCache(boardId, nextImageIds, database);

  // Image objects live in R2, outside SQLite. Remove the ones this content
  // dropped, matching the whiteboard save's reconciliation.
  const previousImageIds = new Set(
    collectNoteImageIds(existing?.document),
  );
  for (const id of collectNoteMarkdownImageIds(existing?.markdown)) {
    previousImageIds.add(id);
  }
  const candidates = [...previousImageIds].filter(
    (imageId) => !nextImageIds.has(imageId),
  );
  if (candidates.length > 0) {
    // Images can be copied between notes. Keep the object while any other
    // document, scene or task still references it.
    const shared = await imageIdsReferencedElsewhere(
      database,
      candidates,
      [boardId],
    );
    await removeSceneImages(
      images,
      candidates.filter((imageId) => !shared.has(imageId)),
    );
  }

  // Do not touch the board row here. It used to refresh boards.updated_at for
  // activity, but activity reads the content rows' updated_at directly and an
  // extra board write would queue a board sync change on every autosave — the
  // same race the whiteboard save deliberately avoids.

  return {
    boardId,
    document: nextDocument,
    format,
    markdown: nextMarkdown,
    updatedAt: now.toISOString(),
  };
}

async function assertNoteSize(content: string): Promise<void> {
  const size = Buffer.byteLength(content, "utf8");
  if (size > MAX_NOTE_BYTES) {
    throw new ApiError(
      "This note is too large to save. Reduce the number or size of images.",
      413,
    );
  }
}
