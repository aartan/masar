import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, columns, images as imagesTable, notes, projects, whiteboards } from "@/db/schema";
import { ApiError } from "@/lib/api";
import { DEFAULT_COLUMNS, type BoardType } from "@/lib/constants";
import { collectNoteImageIds, collectNoteMarkdownImageIds } from "@/lib/note-document";
import type { BoardDetail, BoardSummary } from "@/lib/types";
import type { BoardCreateInput, BoardUpdateInput, MoveBoardInput } from "@/lib/validation";
import {
  assertBoardWritable,
  assertProjectEditableByMember,
  fetchAvailableLabels,
  fetchBoardSummaries,
  fetchBoardSummary,
  fetchColumns,
  fetchTasks,
  nextBoardPositionInProject,
  requireFolder,
  requireProject,
} from "./queries";
import { requireFolderInProject } from "./folders";
import {
  premiumImageClient,
  removeSceneImages,
  sceneImageIds,
  type SceneImageStorage,
} from "./images";
import { deleteBoardCache } from "./image-cache";
import { imageIdsReferencedElsewhere } from "./image-references";
import { ensureDefaultProject } from "./projects";
import { taskImageIdsForBoards } from "./task-images";
import { DEFAULT_PROJECT_NAME } from "@/lib/constants";

export async function listBoards(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardSummary[]> {
  return fetchBoardSummaries(database, ownerId);
}

export async function reorderBoards(
  boardIds: string[],
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardSummary[]> {
  const boardRows = await database
    .select({ id: boards.id })
    .from(boards)
    .where(eq(boards.ownerId, ownerId));

  const existing = new Set(boardRows.map((board) => board.id));
  const incoming = new Set(boardIds);
  if (
    boardIds.length !== incoming.size ||
    existing.size !== incoming.size ||
    boardIds.some((id) => !existing.has(id))
  ) {
    throw new ApiError("Space order must include every space in the workspace exactly once.", 400);
  }

  const archived = await database
    .select({ id: boards.id })
    .from(boards)
    .innerJoin(projects, eq(boards.projectId, projects.id))
    .where(and(eq(boards.ownerId, ownerId), eq(projects.archived, true)));
  if (archived.length > 0) {
    throw new ApiError("Restore archived projects before reordering their spaces.", 409);
  }

  const now = new Date();
  await database.transaction(async (tx) => {
    for (const [index, boardId] of boardIds.entries()) {
      await tx
        .update(boards)
        .set({ position: index, updatedAt: now })
        .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)));
    }
  });

  return fetchBoardSummaries(database, ownerId);
}

/**
 * `boardIds` is the full, final order of the target project's boards; ids from
 * other projects are moved in. Boards cannot leave an archived project.
 */
export async function moveBoard(
  input: MoveBoardInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardSummary[]> {
  const targetProject = await requireProject(database, input.projectId, ownerId);
  await assertProjectEditableByMember(database, targetProject);
  const folderId = input.folderId ?? null;
  if (folderId) {
    await requireFolderInProject(database, folderId, targetProject.id, ownerId);
  }

  const owned = await database
    .select({ id: boards.id, projectId: boards.projectId })
    .from(boards)
    .where(eq(boards.ownerId, ownerId));
  const ownedById = new Map(owned.map((row) => [row.id, row.projectId]));

  const incoming = new Set(input.boardIds);
  if (input.boardIds.length !== incoming.size || input.boardIds.some((id) => !ownedById.has(id))) {
    throw new ApiError("Space order must list owned spaces exactly once.", 400);
  }

  const sourceProjectIds = new Set(
    input.boardIds
      .map((id) => ownedById.get(id))
      .filter((id): id is string => Boolean(id) && id !== input.projectId),
  );
  for (const sourceId of sourceProjectIds) {
    const source = await requireProject(database, sourceId, ownerId);
    await assertProjectEditableByMember(database, source);
  }

  const now = new Date();
  await database.transaction(async (tx) => {
    for (const [index, boardId] of input.boardIds.entries()) {
      await tx
        .update(boards)
        .set({
          projectId: input.projectId,
          folderId,
          position: index,
          updatedAt: now,
        })
        .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)));
    }
  });

  return fetchBoardSummaries(database, ownerId);
}

export async function getBoardDetail(
  boardId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardDetail> {
  const board = await fetchBoardSummary(database, boardId, ownerId);
  if (!board) throw new ApiError("Space not found.", 404);

  const [columnsData, tasksData, labelsData] = await Promise.all([
    fetchColumns(database, boardId, ownerId),
    fetchTasks(database, { ownerId, boardId }),
    fetchAvailableLabels(database, board, ownerId),
  ]);

  return {
    board,
    columns: columnsData,
    tasks: tasksData,
    labels: labelsData,
  };
}

export async function createBoard(
  input: BoardCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardSummary> {
  // Resolve the target project. An explicit projectId must be owned and
  // writable; a folder can also imply its project. Otherwise fall back to the
  // workspace's default project, creating it on first use so a board always
  // has a home.
  let projectId: string;
  const folderId = input.folderId ?? null;
  if (input.projectId) {
    const project = await requireProject(database, input.projectId, ownerId);
    await assertProjectEditableByMember(database, project);
    projectId = project.id;
    if (folderId) {
      await requireFolderInProject(database, folderId, projectId, ownerId);
    }
  } else if (folderId) {
    const folder = await requireFolder(database, folderId, ownerId);
    const project = await requireProject(database, folder.projectId, ownerId);
    await assertProjectEditableByMember(database, project);
    projectId = project.id;
  } else {
    projectId = await ensureDefaultProject(ownerId, DEFAULT_PROJECT_NAME, database);
    await assertProjectEditableByMember(
      database,
      await requireProject(database, projectId, ownerId),
    );
  }

  const type: BoardType = input.type ?? "kanban";
  const position = await nextBoardPositionInProject(database, projectId, folderId);
  const boardId = randomUUID();
  const now = new Date();

  await database.transaction(async (tx) => {
    await tx.insert(boards).values({
      id: boardId,
      ownerId,
      projectId,
      folderId,
      type,
      name: input.name,
      description: input.description?.trim() || null,
      position,
      createdAt: now,
      updatedAt: now,
    });

    if (type === "whiteboard") {
      await tx.insert(whiteboards).values({
        boardId,
        scene: "{}",
        updatedAt: now,
      });
    } else if (type === "note") {
      await tx.insert(notes).values({
        boardId,
        document: "[]",
        updatedAt: now,
      });
    } else {
      await tx.insert(columns).values(
        DEFAULT_COLUMNS.map((column, index) => ({
          id: randomUUID(),
          boardId,
          name: column.name,
          position: index,
          isDone: column.isDone,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
  });

  const board = await fetchBoardSummary(database, boardId, ownerId);
  if (!board) throw new ApiError("Space could not be created.", 500);
  return board;
}

export async function updateBoard(
  boardId: string,
  input: BoardUpdateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<BoardSummary> {
  const existing = await assertBoardWritable(database, boardId, ownerId);

  let targetProjectId = input.projectId ?? existing.projectId;
  let targetFolderId = input.folderId !== undefined ? (input.folderId ?? null) : existing.folderId;

  if (input.folderId) {
    const folder = await requireFolder(database, input.folderId, ownerId);
    if (input.projectId && folder.projectId !== input.projectId) {
      throw new ApiError("That folder belongs to another project.", 400);
    }
    targetProjectId = folder.projectId;
    targetFolderId = folder.id;
  }

  if (input.projectId !== undefined && input.projectId !== existing.projectId) {
    const target = await requireProject(database, input.projectId, ownerId);
    await assertProjectEditableByMember(database, target);
    targetProjectId = target.id;
    // A project move must never leave the space pointing at a folder from the
    // old project. Only keep a folder when it was explicitly supplied above.
    if (input.folderId === undefined) targetFolderId = null;
  }

  if (targetProjectId) {
    const target = await requireProject(database, targetProjectId, ownerId);
    await assertProjectEditableByMember(database, target);
    if (targetFolderId) {
      await requireFolderInProject(database, targetFolderId, targetProjectId, ownerId);
    }
  } else if (targetFolderId) {
    throw new ApiError("A folder requires a project.", 400);
  }

  const containerChanged =
    targetProjectId !== existing.projectId || targetFolderId !== existing.folderId;
  const position =
    containerChanged && targetProjectId
      ? await nextBoardPositionInProject(database, targetProjectId, targetFolderId)
      : undefined;

  await database
    .update(boards)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined
        ? { description: input.description?.trim() || null }
        : {}),
      ...(input.rememberViewport !== undefined ? { rememberViewport: input.rememberViewport } : {}),
      ...(targetProjectId !== existing.projectId || input.projectId !== undefined
        ? { projectId: targetProjectId }
        : {}),
      ...(targetFolderId !== existing.folderId || input.folderId !== undefined
        ? { folderId: targetFolderId }
        : {}),
      ...(position !== undefined ? { position } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)));

  const board = await fetchBoardSummary(database, boardId, ownerId);
  if (!board) throw new ApiError("Space not found.", 404);
  return board;
}

export async function deleteBoard(
  boardId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<void> {
  await assertBoardWritable(database, boardId, ownerId);

  // Collect image ids before the board (and its scene/document) disappears.
  // Both the content markers and the local metadata table are consulted
  // because a board synced from another device may have references without
  // local metadata.
  const [[sceneRow], [noteRow]] = await Promise.all([
    database
      .select({ scene: whiteboards.scene })
      .from(whiteboards)
      .where(eq(whiteboards.boardId, boardId))
      .limit(1),
    database
      .select({ document: notes.document, markdown: notes.markdown })
      .from(notes)
      .where(eq(notes.boardId, boardId))
      .limit(1),
  ]);
  const stored = await database
    .select({ id: imagesTable.id })
    .from(imagesTable)
    .where(eq(imagesTable.boardId, boardId));
  const imageIds = sceneImageIds(sceneRow?.scene);
  for (const id of collectNoteImageIds(noteRow?.document)) imageIds.add(id);
  for (const id of collectNoteMarkdownImageIds(noteRow?.markdown)) {
    imageIds.add(id);
  }
  for (const row of stored) imageIds.add(row.id);
  for (const id of await taskImageIdsForBoards(database, [boardId])) {
    imageIds.add(id);
  }

  // Local image copies must not outlive the board (the FK also cascades, but
  // foreign keys are not always enforced on every connection).
  await deleteBoardCache(boardId, database);

  await database.delete(boards).where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)));

  const shared = await imageIdsReferencedElsewhere(database, imageIds, [boardId]);
  await removeSceneImages(
    images,
    [...imageIds].filter((imageId) => !shared.has(imageId)),
  );
}
