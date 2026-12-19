import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import {
  boards,
  columns,
  folders,
  images as imagesTable,
  labels,
  notes,
  projects,
  tasks,
  whiteboards,
} from "@/db/schema";
import { ApiError } from "@/lib/api";
import {
  collectNoteImageIds,
  collectNoteMarkdownImageIds,
} from "@/lib/note-document";
import type { ProjectDetail, ProjectSummary } from "@/lib/types";
import type { ProjectCreateInput, ProjectUpdateInput } from "@/lib/validation";
import {
  premiumImageClient,
  removeSceneImages,
  sceneImageIds,
  type SceneImageStorage,
} from "./images";
import { deleteBoardsCache } from "./image-cache";
import { imageIdsReferencedElsewhere } from "./image-references";
import { taskImageIdsForBoards } from "./task-images";
import { assertProjectWritable,
  fetchBoardSummaries,
  fetchFolderSummaries,
  fetchProjectSummaries,
  nextProjectPosition,
  requireProject,
} from "./queries";
import { getDashboardData } from "./stats";

export async function listProjects(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary[]> {
  return fetchProjectSummaries(database, ownerId);
}

async function fetchProjectSummary(
  database: AppDatabase,
  projectId: string,
  ownerId: string,
): Promise<ProjectSummary | null> {
  const all = await fetchProjectSummaries(database, ownerId);
  return all.find((project) => project.id === projectId) ?? null;
}

export async function createProject(
  input: ProjectCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary> {
  const position = await nextProjectPosition(database, ownerId);
  const id = randomUUID();
  const now = new Date();
  await database.insert(projects).values({
    id,
    ownerId,
    name: input.name,
    description: input.description?.trim() || null,
    position,
    archived: false,
    createdAt: now,
    updatedAt: now,
  });
  const summary = await fetchProjectSummary(database, id, ownerId);
  if (!summary) throw new ApiError("Project could not be created.", 500);
  return summary;
}

/**
 * Create the default project of a brand-new workspace (or return it if one
 * already exists). Used when a board is created without a project so there is
 * always somewhere for boards to live.
 */
export async function ensureDefaultProject(
  ownerId: string,
  name: string,
  database: AppDatabase = getDb(),
): Promise<string> {
  const [existing] = await database
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.ownerId, ownerId), eq(projects.archived, false)))
    .orderBy(asc(projects.position), asc(projects.createdAt))
    .limit(1);
  if (existing) return existing.id;
  const created = await createProject({ name }, ownerId, database);
  return created.id;
}

export async function updateProject(
  projectId: string,
  input: ProjectUpdateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary> {
  const project = await requireProject(database, projectId, ownerId);
  assertProjectWritable(project);
  await database
    .update(projects)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined
        ? { description: input.description?.trim() || null }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  const summary = await fetchProjectSummary(database, projectId, ownerId);
  if (!summary) throw new ApiError("Project not found.", 404);
  return summary;
}

export async function reorderProjects(
  projectIds: string[],
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary[]> {
  const rows = await database
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.ownerId, ownerId));

  const existing = new Set(rows.map((row) => row.id));
  const incoming = new Set(projectIds);
  if (
    projectIds.length !== incoming.size ||
    existing.size !== incoming.size ||
    projectIds.some((id) => !existing.has(id))
  ) {
    throw new ApiError(
      "Project order must include every project in the workspace exactly once.",
      400,
    );
  }

  const now = new Date();
  await database.transaction(async (tx) => {
    for (const [index, projectId] of projectIds.entries()) {
      await tx
        .update(projects)
        .set({ position: index, updatedAt: now })
        .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
    }
  });

  return fetchProjectSummaries(database, ownerId);
}

export async function archiveProject(
  projectId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary> {
  await requireProject(database, projectId, ownerId);
  await database
    .update(projects)
    .set({ archived: true, archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  const summary = await fetchProjectSummary(database, projectId, ownerId);
  if (!summary) throw new ApiError("Project not found.", 404);
  return summary;
}

export async function restoreProject(
  projectId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectSummary> {
  await requireProject(database, projectId, ownerId);
  await database
    .update(projects)
    .set({ archived: false, archivedAt: null, updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  const summary = await fetchProjectSummary(database, projectId, ownerId);
  if (!summary) throw new ApiError("Project not found.", 404);
  return summary;
}

export async function getProjectDetail(
  projectId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<ProjectDetail> {
  await requireProject(database, projectId, ownerId);
  const summary = await fetchProjectSummary(database, projectId, ownerId);
  if (!summary) throw new ApiError("Project not found.", 404);
  const [allBoards, projectFolders, dashboard] = await Promise.all([
    fetchBoardSummaries(database, ownerId),
    fetchFolderSummaries(database, ownerId, projectId),
    getDashboardData(ownerId, database, projectId),
  ]);
  return {
    project: summary,
    folders: projectFolders,
    boards: allBoards.filter((board) => board.projectId === projectId),
    totals: {
      boards: dashboard.totals.boards,
      tasks: dashboard.totals.tasks,
      done: dashboard.totals.done,
      open: dashboard.totals.open,
      overdue: dashboard.totals.overdue,
      dueSoon: dashboard.totals.dueSoon,
      totalEffort: dashboard.totals.totalEffort,
    },
    upcoming: dashboard.upcoming,
    activity: dashboard.activity,
  };
}

export async function getProjectDeletionSummary(
  projectId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<{ boardCount: number; taskCount: number; whiteboardCount: number }> {
  const summary = await fetchProjectSummary(database, projectId, ownerId);
  if (!summary) throw new ApiError("Project not found.", 404);
  return {
    boardCount: summary.boardCount,
    taskCount: summary.taskCount,
    whiteboardCount: summary.whiteboardCount,
  };
}

/**
 * Permanent deletion. Children are deleted explicitly, child-first, inside one
 * transaction so the SQLite delete triggers queue a tombstone for every row —
 * relying on FK cascade would skip the row triggers and leave orphaned cloud
 * data after the next sync. The caller must have archived the project and
 * typed its exact name to confirm the destructive action.
 */
export async function deleteProject(
  projectId: string,
  ownerId: string,
  confirmation: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<void> {
  const project = await requireProject(database, projectId, ownerId);
  if (!project.archived) {
    throw new ApiError(
      "Archive this project before deleting it permanently.",
      409,
    );
  }
  if (confirmation.trim() !== project.name) {
    throw new ApiError(`Type "${project.name}" exactly to confirm deletion.`, 400);
  }

  const projectBoards = await database
    .select({ id: boards.id })
    .from(boards)
    .where(and(eq(boards.projectId, projectId), eq(boards.ownerId, ownerId)));
  const boardIds = projectBoards.map((row) => row.id);

  // Image objects live in R2, outside the SQLite cascade. Gather their ids
  // before the scenes, documents and metadata rows are deleted.
  const imageIds = new Set<string>();
  if (boardIds.length > 0) {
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
  }

  // Local image copies must not outlive the project.
  await deleteBoardsCache(boardIds, database);

  await database.transaction(async (tx) => {
    for (const boardId of boardIds) {
      // tasks cascade-delete subtasks/comments/task_labels via their own
      // triggers only if deleted as rows; delete the leaf tables first.
      const boardTasks = await tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.boardId, boardId));
      for (const task of boardTasks) {
        await tx.delete(tasks).where(eq(tasks.id, task.id));
      }
      await tx.delete(columns).where(eq(columns.boardId, boardId));
      await tx.delete(labels).where(eq(labels.boardId, boardId));
      await tx.delete(whiteboards).where(eq(whiteboards.boardId, boardId));
      await tx.delete(notes).where(eq(notes.boardId, boardId));
      await tx.delete(boards).where(eq(boards.id, boardId));
    }
    // Delete folder rows leaf-first so the self-reference never needs to
    // promote or detach a folder that is also being deleted, while still
    // firing one tombstone trigger per folder.
    const folderRows = await tx
      .select({ id: folders.id, parentId: folders.parentId })
      .from(folders)
      .where(eq(folders.projectId, projectId));
    const remaining = new Map(folderRows.map((row) => [row.id, row.parentId]));
    while (remaining.size > 0) {
      const leafIds = Array.from(remaining.entries())
        .filter(([, parentId]) => !parentId || !remaining.has(parentId))
        .map(([id]) => id);
      if (leafIds.length === 0) break;
      for (const id of leafIds) {
        await tx.delete(folders).where(eq(folders.id, id));
        remaining.delete(id);
      }
    }

    await tx
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  });

  const shared = await imageIdsReferencedElsewhere(
    database,
    imageIds,
    boardIds,
  );
  await removeSceneImages(
    images,
    [...imageIds].filter((imageId) => !shared.has(imageId)),
  );
}
