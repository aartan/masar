import { randomUUID } from "node:crypto";

import { and, asc, eq, isNull } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { labels, type LabelRow } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { Label } from "@/lib/types";
import type { LabelCreateInput, LabelUpdateInput } from "@/lib/validation";
import { assertProjectManagementAllowed } from "./collaboration";
import {
  assertBoardWritable,
  assertProjectEditableByMember,
  isUniqueConstraintError,
  requireLabel,
  requireProject,
  serializeLabel,
} from "./queries";

/** Where a new label lives: workspace-wide, inside one project, or (legacy) one space. */
export type LabelScopeInput =
  | { scope: "global" }
  | { scope: "project"; projectId: string }
  | { scope: "board"; boardId: string };

/** Resolves and asserts the container of an existing label is writable. */
async function assertLabelWritable(
  database: AppDatabase,
  ownerId: string,
  label: Pick<LabelRow, "boardId" | "projectId">,
): Promise<void> {
  if (label.projectId) {
    const project = await requireProject(database, label.projectId, ownerId);
    await assertProjectEditableByMember(database, project);
  } else if (label.boardId) {
    await assertBoardWritable(database, label.boardId, ownerId);
  }
}

/** Resolves a creation scope and asserts its container is writable. */
async function resolveScope(
  database: AppDatabase,
  ownerId: string,
  input: LabelScopeInput,
): Promise<{ boardId: string | null; projectId: string | null }> {
  if (input.scope === "project") {
    const project = await requireProject(database, input.projectId, ownerId);
    await assertProjectEditableByMember(database, project);
    await assertProjectManagementAllowed(database, project.id);
    return { boardId: null, projectId: project.id };
  }
  if (input.scope === "board") {
    await assertBoardWritable(database, input.boardId, ownerId);
    return { boardId: input.boardId, projectId: null };
  }
  return { boardId: null, projectId: null };
}

export async function createLabel(
  ownerId: string,
  input: LabelCreateInput & LabelScopeInput,
  database: AppDatabase = getDb(),
): Promise<Label> {
  const { boardId, projectId } = await resolveScope(database, ownerId, input);
  const id = randomUUID();
  const now = new Date();

  try {
    await database.insert(labels).values({
      id,
      ownerId,
      boardId,
      projectId,
      name: input.name,
      color: input.color ?? "slate",
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ApiError("A label with that name already exists.", 409);
    }
    throw error;
  }

  const [row] = await database.select().from(labels).where(eq(labels.id, id)).limit(1);
  if (!row) throw new ApiError("Label could not be created.", 500);
  return serializeLabel(row);
}

/**
 * Creates a label in the space's project. Spaces always belong to a project
 * after `getLocalUser()` runs; the rare project-less legacy space keeps
 * board-scoped labels.
 */
export async function createLabelForBoard(
  boardId: string,
  input: LabelCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Label> {
  const board = await assertBoardWritable(database, boardId, ownerId);
  if (board.projectId) {
    return createLabel(
      ownerId,
      { ...input, scope: "project", projectId: board.projectId },
      database,
    );
  }
  return createLabel(ownerId, { ...input, scope: "board", boardId }, database);
}

/** Workspace-wide labels, in creation order like board contexts. */
export async function listGlobalLabels(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Label[]> {
  const rows = await database
    .select()
    .from(labels)
    .where(and(eq(labels.ownerId, ownerId), isNull(labels.boardId), isNull(labels.projectId)))
    .orderBy(asc(labels.createdAt));
  return rows.map(serializeLabel);
}

/** Labels scoped to one project, in creation order. */
export async function listProjectLabels(
  projectId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Label[]> {
  const rows = await database
    .select()
    .from(labels)
    .where(
      and(eq(labels.ownerId, ownerId), isNull(labels.boardId), eq(labels.projectId, projectId)),
    )
    .orderBy(asc(labels.createdAt));
  return rows.map(serializeLabel);
}

export async function updateLabel(
  labelId: string,
  input: LabelUpdateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Label> {
  const existing = await requireLabel(database, labelId, ownerId);
  await assertLabelWritable(database, ownerId, existing);

  try {
    await database
      .update(labels)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        updatedAt: new Date(),
      })
      .where(eq(labels.id, labelId));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ApiError("A label with that name already exists.", 409);
    }
    throw error;
  }

  const [row] = await database.select().from(labels).where(eq(labels.id, labelId)).limit(1);
  if (!row) throw new ApiError("Label not found.", 404);
  return serializeLabel(row);
}

export async function deleteLabel(
  labelId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<void> {
  const label = await requireLabel(database, labelId, ownerId);
  await assertLabelWritable(database, ownerId, label);
  await database.delete(labels).where(eq(labels.id, labelId));
}
