import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, folders, projects } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { ProjectDetail, ProjectSummary } from "@/lib/types";
import type { ProjectCreateInput, ProjectUpdateInput } from "@/lib/validation";
import {
  collectBoardImageIds,
  deleteBoardRows,
  deleteFolderRowsLeafFirst,
  removeUnreferencedBoardImages,
} from "./board-cleanup";
import { premiumImageClient, type SceneImageStorage } from "./images";
import { deleteBoardsCache } from "./image-cache";
import { listProjectLabels } from "./labels";
import { assertProjectManagementAllowed } from "./collaboration";
import {
  assertProjectEditableByMember,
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
  await assertProjectEditableByMember(database, project);
  await assertProjectManagementAllowed(database, projectId);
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
  await assertProjectManagementAllowed(database, projectId);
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
  await assertProjectManagementAllowed(database, projectId);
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
  const [allBoards, projectFolders, projectLabels, dashboard] = await Promise.all([
    fetchBoardSummaries(database, ownerId),
    fetchFolderSummaries(database, ownerId, projectId),
    listProjectLabels(projectId, ownerId, database),
    getDashboardData(ownerId, database, projectId),
  ]);
  return {
    project: summary,
    folders: projectFolders,
    boards: allBoards.filter((board) => board.projectId === projectId),
    labels: projectLabels,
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
 * Children are deleted explicitly, child-first, so the SQLite delete triggers
 * queue a tombstone for every row; the FK cascade would skip them and leave
 * orphaned cloud data. The project must be archived first.
 */
export async function deleteProject(
  projectId: string,
  ownerId: string,
  confirmation: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<void> {
  const project = await requireProject(database, projectId, ownerId);
  await assertProjectManagementAllowed(database, projectId);
  if (!project.archived) {
    throw new ApiError("Archive this project before deleting it permanently.", 409);
  }
  if (confirmation.trim() !== project.name) {
    throw new ApiError(`Type "${project.name}" exactly to confirm deletion.`, 400);
  }

  const projectBoards = await database
    .select({ id: boards.id })
    .from(boards)
    .where(and(eq(boards.projectId, projectId), eq(boards.ownerId, ownerId)));
  const boardIds = projectBoards.map((row) => row.id);

  const imageIds = await collectBoardImageIds(database, boardIds);
  await deleteBoardsCache(boardIds, database);

  await database.transaction(async (tx) => {
    await deleteBoardRows(tx, boardIds);
    const folderRows = await tx
      .select({ id: folders.id, parentId: folders.parentId })
      .from(folders)
      .where(eq(folders.projectId, projectId));
    await deleteFolderRowsLeafFirst(tx, folderRows);

    await tx.delete(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  });

  await removeUnreferencedBoardImages(database, images, imageIds, boardIds);
}
