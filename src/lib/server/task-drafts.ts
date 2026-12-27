import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { columns, taskDrafts, type TaskDraftRow } from "@/db/schema";
import { ApiError } from "@/lib/api";
import type { Priority, TaskComplexity } from "@/lib/constants";
import type { TaskDetail, TaskDraft } from "@/lib/types";
import type { TaskCreateInput, TaskDraftSaveInput } from "@/lib/validation";
import {
  assertBoardWritable,
  assertLabelsAvailable,
  availableLabelIds,
  requireColumn,
} from "./queries";
import { createTask } from "./tasks";

function parseLabelIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || seen.has(item)) continue;
      seen.add(item);
      ids.push(item);
    }
    return ids;
  } catch {
    return [];
  }
}

function serializeTaskDraft(row: TaskDraftRow, labelIds: string[]): TaskDraft {
  return {
    id: row.id,
    boardId: row.boardId,
    columnId: row.columnId,
    title: row.title,
    description: row.description,
    priority: row.priority as Priority,
    complexity: row.complexity as TaskComplexity | null,
    dueDate: row.dueDate,
    labelIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Drops label ids no longer available in the space's context (labels are not FK-linked). */
async function existingContextLabelIds(
  database: AppDatabase,
  board: { id: string; projectId: string | null },
  ownerId: string,
  labelIds: string[],
): Promise<string[]> {
  return availableLabelIds(database, board, ownerId, labelIds);
}

export async function getTaskDraft(
  boardId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDraft | null> {
  const board = await assertBoardWritable(database, boardId, ownerId);
  const [row] = await database
    .select()
    .from(taskDrafts)
    .where(eq(taskDrafts.boardId, boardId))
    .limit(1);
  if (!row) return null;

  const labelIds = await existingContextLabelIds(
    database,
    board,
    ownerId,
    parseLabelIds(row.labelIds),
  );

  // Column deletion sets the FK to null; this also guards any stale id left by
  // a restore or external edit.
  let columnId = row.columnId;
  if (columnId) {
    const [column] = await database
      .select({ id: columns.id })
      .from(columns)
      .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
      .limit(1);
    if (!column) columnId = null;
  }

  return serializeTaskDraft({ ...row, columnId }, labelIds);
}

export async function saveTaskDraft(
  boardId: string,
  input: TaskDraftSaveInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDraft> {
  const board = await assertBoardWritable(database, boardId, ownerId);

  if (input.columnId) {
    const column = await requireColumn(database, input.columnId, ownerId);
    if (column.boardId !== boardId) {
      throw new ApiError("That column does not belong to this space.", 400);
    }
  }

  const labelIds = await assertLabelsAvailable(database, board, ownerId, input.labelIds ?? []);
  const now = new Date();
  const values = {
    columnId: input.columnId ?? null,
    title: input.title,
    description: input.description || null,
    priority: input.priority ?? "none",
    complexity: input.complexity ?? null,
    dueDate: input.dueDate ?? null,
    labelIds: JSON.stringify(labelIds),
    updatedAt: now,
  };

  await database
    .insert(taskDrafts)
    .values({ id: randomUUID(), boardId, createdAt: now, ...values })
    .onConflictDoUpdate({ target: taskDrafts.boardId, set: values });

  const [row] = await database
    .select()
    .from(taskDrafts)
    .where(eq(taskDrafts.boardId, boardId))
    .limit(1);
  if (!row) throw new ApiError("Draft could not be saved.", 500);
  return serializeTaskDraft(row, labelIds);
}

export async function deleteTaskDraft(
  boardId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<void> {
  await assertBoardWritable(database, boardId, ownerId);
  await database.delete(taskDrafts).where(eq(taskDrafts.boardId, boardId));
}

/**
 * Creates the real task and removes the draft in one transaction, so a failed
 * publish never loses the draft and a successful one never leaves it behind.
 */
export async function publishTaskDraft(
  boardId: string,
  input: TaskCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  return createTask(boardId, input, ownerId, database, {
    afterInsert: async (tx) => {
      await tx.delete(taskDrafts).where(eq(taskDrafts.boardId, boardId));
    },
  });
}
