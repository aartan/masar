import { eq, inArray } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import {
  boards,
  columns,
  folders,
  images as imagesTable,
  labels,
  notes,
  taskDrafts,
  tasks,
  whiteboards,
} from "@/db/schema";
import { collectNoteImageIds, collectNoteMarkdownImageIds } from "@/lib/note-document";
import { removeSceneImages, sceneImageIds, type SceneImageStorage } from "./images";
import { imageIdsReferencedElsewhere } from "./image-references";
import { taskImageIdsForBoards } from "./task-images";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

/**
 * Image objects live outside SQLite. Collect every image referenced by the
 * boards before their scenes, documents, attachment rows and metadata vanish.
 */
export async function collectBoardImageIds(
  database: AppDatabase,
  boardIds: string[],
): Promise<Set<string>> {
  const imageIds = new Set<string>();
  if (boardIds.length === 0) return imageIds;

  const [scenes, documents] = await Promise.all([
    database
      .select({ scene: whiteboards.scene })
      .from(whiteboards)
      .where(inArray(whiteboards.boardId, boardIds)),
    database
      .select({ document: notes.document, markdown: notes.markdown })
      .from(notes)
      .where(inArray(notes.boardId, boardIds)),
  ]);
  for (const scene of scenes) {
    for (const imageId of sceneImageIds(scene.scene)) imageIds.add(imageId);
  }
  for (const document of documents) {
    for (const imageId of collectNoteImageIds(document.document)) {
      imageIds.add(imageId);
    }
    for (const imageId of collectNoteMarkdownImageIds(document.markdown)) {
      imageIds.add(imageId);
    }
  }
  const stored = await database
    .select({ id: imagesTable.id })
    .from(imagesTable)
    .where(inArray(imagesTable.boardId, boardIds));
  for (const row of stored) imageIds.add(row.id);
  for (const id of await taskImageIdsForBoards(database, boardIds)) {
    imageIds.add(id);
  }
  return imageIds;
}

/**
 * Delete boards and their child rows explicitly so delete triggers fire for
 * every synced entity. Tasks are deleted as rows before their board so the
 * database cascades remove their subtasks, comments, labels, dependencies and
 * image attachments.
 */
export async function deleteBoardRows(tx: Transaction, boardIds: string[]): Promise<void> {
  for (const boardId of boardIds) {
    const boardTasks = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.boardId, boardId));
    for (const task of boardTasks) {
      await tx.delete(tasks).where(eq(tasks.id, task.id));
    }
    await tx.delete(taskDrafts).where(eq(taskDrafts.boardId, boardId));
    await tx.delete(columns).where(eq(columns.boardId, boardId));
    await tx.delete(labels).where(eq(labels.boardId, boardId));
    await tx.delete(whiteboards).where(eq(whiteboards.boardId, boardId));
    await tx.delete(notes).where(eq(notes.boardId, boardId));
    await tx.delete(boards).where(eq(boards.id, boardId));
  }
}

/**
 * Delete folder rows leaf-first so the self-reference never needs to promote
 * or detach a folder that is also being deleted, while still firing one
 * tombstone trigger per folder.
 */
export async function deleteFolderRowsLeafFirst(
  tx: Transaction,
  folderRows: Array<{ id: string; parentId: string | null }>,
): Promise<void> {
  const remaining = new Map(folderRows.map((row) => [row.id, row.parentId]));
  while (remaining.size > 0) {
    const leafIds = Array.from(remaining.entries())
      .filter(([, parentId]) => !parentId || !remaining.has(parentId))
      .map(([id]) => id);
    if (leafIds.length === 0) {
      // Corrupt cyclic data: delete the remaining rows directly so they do
      // not survive a deletion request.
      for (const id of Array.from(remaining.keys())) {
        await tx.delete(folders).where(eq(folders.id, id));
      }
      remaining.clear();
      break;
    }
    for (const id of leafIds) {
      await tx.delete(folders).where(eq(folders.id, id));
      remaining.delete(id);
    }
  }
}

export async function removeUnreferencedBoardImages(
  database: AppDatabase,
  images: SceneImageStorage | null,
  imageIds: Set<string>,
  boardIds: string[],
): Promise<void> {
  if (imageIds.size === 0) return;
  const shared = await imageIdsReferencedElsewhere(database, imageIds, boardIds);
  await removeSceneImages(
    images,
    [...imageIds].filter((imageId) => !shared.has(imageId)),
  );
}
