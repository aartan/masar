import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, folders } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { FolderSummary } from "@/lib/types";
import type { FolderCreateInput, FolderUpdateInput, MoveFolderInput } from "@/lib/validation";
import {
  collectBoardImageIds,
  deleteBoardRows,
  deleteFolderRowsLeafFirst,
  removeUnreferencedBoardImages,
} from "./board-cleanup";
import { premiumImageClient, type SceneImageStorage } from "./images";
import { deleteBoardsCache } from "./image-cache";
import {
  assertProjectEditableByMember,
  fetchFolderSummaries,
  nextFolderPosition,
  requireFolder,
  requireProject,
} from "./queries";

export async function listFolders(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<FolderSummary[]> {
  return fetchFolderSummaries(database, ownerId);
}

async function folderWithWritableProject(database: AppDatabase, folderId: string, ownerId: string) {
  const folder = await requireFolder(database, folderId, ownerId);
  const project = await requireProject(database, folder.projectId, ownerId);
  await assertProjectEditableByMember(database, project);
  return { folder, project };
}

export async function requireFolderInProject(
  database: AppDatabase,
  folderId: string,
  projectId: string,
  ownerId: string,
) {
  const folder = await requireFolder(database, folderId, ownerId);
  if (folder.projectId !== projectId) {
    throw new ApiError("That folder belongs to another project.", 400);
  }
  return folder;
}

async function assertValidFolderParent(
  database: AppDatabase,
  folderId: string,
  parentId: string | null,
  projectId: string,
  ownerId: string,
) {
  if (!parentId) return null;
  if (parentId === folderId) {
    throw new ApiError("A folder cannot be moved inside itself.", 400);
  }

  const parent = await requireFolder(database, parentId, ownerId);
  if (parent.projectId !== projectId) {
    throw new ApiError("Folders cannot be moved between projects.", 400);
  }

  const seen = new Set<string>();
  let cursor: typeof parent | null = parent;
  while (cursor) {
    if (cursor.id === folderId) {
      throw new ApiError("A folder cannot be moved inside one of its own subfolders.", 400);
    }
    if (!cursor.parentId) break;
    if (seen.has(cursor.id)) break;
    seen.add(cursor.id);
    cursor = await requireFolder(database, cursor.parentId, ownerId);
    if (cursor.projectId !== projectId) {
      throw new ApiError("Folders cannot be moved between projects.", 400);
    }
  }
  return parent;
}

export async function createFolder(
  input: FolderCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<FolderSummary> {
  const project = await requireProject(database, input.projectId, ownerId);
  await assertProjectEditableByMember(database, project);

  const parentId = input.parentId ?? null;
  if (parentId) {
    await requireFolderInProject(database, parentId, project.id, ownerId);
  }

  const position = await nextFolderPosition(database, project.id, parentId);
  const id = randomUUID();
  const now = new Date();
  await database.insert(folders).values({
    id,
    ownerId,
    projectId: project.id,
    parentId,
    name: input.name,
    position,
    createdAt: now,
    updatedAt: now,
  });

  const summary = (await fetchFolderSummaries(database, ownerId, project.id)).find(
    (folder) => folder.id === id,
  );
  if (!summary) throw new ApiError("Folder could not be created.", 500);
  return summary;
}

export async function updateFolder(
  folderId: string,
  input: FolderUpdateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<FolderSummary> {
  const { folder } = await folderWithWritableProject(database, folderId, ownerId);
  await database
    .update(folders)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(folders.id, folder.id), eq(folders.ownerId, ownerId)));

  const summary = (await fetchFolderSummaries(database, ownerId, folder.projectId)).find(
    (row) => row.id === folder.id,
  );
  if (!summary) throw new ApiError("Folder not found.", 404);
  return summary;
}

export async function moveFolder(
  folderId: string,
  input: MoveFolderInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<FolderSummary[]> {
  const { folder } = await folderWithWritableProject(database, folderId, ownerId);
  const parentId = input.parentId ?? null;
  await assertValidFolderParent(database, folder.id, parentId, folder.projectId, ownerId);

  const now = new Date();
  await database.transaction(async (tx) => {
    const sourceParentId = folder.parentId;
    const sourceSiblings = (
      await tx
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.projectId, folder.projectId),
            sourceParentId ? eq(folders.parentId, sourceParentId) : isNull(folders.parentId),
          ),
        )
        .orderBy(asc(folders.position), asc(folders.createdAt))
    )
      .map((row) => row.id)
      .filter((id) => id !== folder.id);

    const destinationSiblings =
      sourceParentId === parentId
        ? sourceSiblings
        : (
            await tx
              .select({ id: folders.id })
              .from(folders)
              .where(
                and(
                  eq(folders.projectId, folder.projectId),
                  parentId ? eq(folders.parentId, parentId) : isNull(folders.parentId),
                ),
              )
              .orderBy(asc(folders.position), asc(folders.createdAt))
          ).map((row) => row.id);

    const next = [...destinationSiblings];
    next.splice(Math.min(Math.max(input.index, 0), next.length), 0, folder.id);

    if (sourceParentId !== parentId) {
      for (const [index, id] of sourceSiblings.entries()) {
        await tx
          .update(folders)
          .set({ position: index, updatedAt: now })
          .where(and(eq(folders.id, id), eq(folders.ownerId, ownerId)));
      }
    }

    for (const [index, id] of next.entries()) {
      await tx
        .update(folders)
        .set({
          parentId,
          position: index,
          ...(id === folder.id ? { updatedAt: now } : {}),
        })
        .where(and(eq(folders.id, id), eq(folders.ownerId, ownerId)));
    }
  });

  return fetchFolderSummaries(database, ownerId);
}

/**
 * Permanently deletes the folder, its descendant folders, and every space in
 * that subtree. Rows are deleted explicitly so the SQLite delete triggers
 * queue a sync tombstone for each entity and its contents.
 */
export async function deleteFolder(
  folderId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<void> {
  const { folder } = await folderWithWritableProject(database, folderId, ownerId);

  const projectFolders = await database
    .select({ id: folders.id, parentId: folders.parentId })
    .from(folders)
    .where(and(eq(folders.projectId, folder.projectId), eq(folders.ownerId, ownerId)));
  const childrenByParent = new Map<string, Array<{ id: string; parentId: string | null }>>();
  for (const row of projectFolders) {
    if (!row.parentId) continue;
    const children = childrenByParent.get(row.parentId) ?? [];
    children.push(row);
    childrenByParent.set(row.parentId, children);
  }
  const subtreeIds = new Set<string>([folder.id]);
  const queue = [folder.id];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current) ?? []) {
      if (subtreeIds.has(child.id)) continue;
      subtreeIds.add(child.id);
      queue.push(child.id);
    }
  }
  const subtreeRows = projectFolders.filter((row) => subtreeIds.has(row.id));

  const folderBoards = await database
    .select({ id: boards.id })
    .from(boards)
    .where(
      and(
        eq(boards.projectId, folder.projectId),
        eq(boards.ownerId, ownerId),
        inArray(boards.folderId, [...subtreeIds]),
      ),
    );
  const boardIds = folderBoards.map((row) => row.id);

  const imageIds = await collectBoardImageIds(database, boardIds);
  await deleteBoardsCache(boardIds, database);

  await database.transaction(async (tx) => {
    await deleteBoardRows(tx, boardIds);
    await deleteFolderRowsLeafFirst(tx, subtreeRows);
  });

  await removeUnreferencedBoardImages(database, images, imageIds, boardIds);
}
