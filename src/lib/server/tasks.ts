import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, columns, comments, subtasks, taskImages, taskLabels, tasks } from "@/db/schema";
import { ApiError } from "@/lib/api";
import {
  assertAssigneeEligible,
  assertOwnerEligible,
  listProjectAssignees,
} from "@/lib/server/assignees";
import { commentPermissionContext, commentPermissions } from "@/lib/server/comment-permissions";
import { workspaceUserId } from "@/lib/server/collaboration";
import type {
  Comment,
  ProjectAssignmentDirectory,
  Subtask,
  Task,
  TaskDetail,
  TaskDetailResponse,
} from "@/lib/types";
import type {
  ReorderTasksInput,
  TaskBulkDeleteInput,
  TaskBulkMoveInput,
  TaskCreateInput,
  TaskMoveInput,
  TaskUpdateInput,
} from "@/lib/validation";
import {
  assertBoardWritable,
  assertLabelsAvailable,
  assertTaskWritable,
  availableLabelIds,
  fetchColumns,
  fetchTasks,
  nextTaskPosition,
  requireBoard,
  requireColumn,
} from "./queries";
import { cleanupDeletedTaskImages, fetchTaskImages } from "./task-images";
import { fetchDependencyInfo } from "./task-dependencies";
import { assignTaskCodeForCreate } from "./task-code-assignment";
import { formatTaskCode, normalizeTaskCode } from "./task-codes";
import { premiumImageClient, type SceneImageStorage } from "./images";

export function serializeSubtask(row: {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  position: number;
  createdAt: Date;
}): Subtask {
  return {
    id: row.id,
    taskId: row.taskId,
    title: row.title,
    completed: row.completed,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeComment(
  row: {
    id: string;
    taskId: string | null;
    whiteboardId?: string | null;
    noteId?: string | null;
    author: string;
    authorId?: string | null;
    parentId?: string | null;
    body: string;
    deleted?: boolean;
    createdAt: Date;
    updatedAt?: Date | null;
  },
  permissions: { canEdit: boolean; canDelete: boolean },
): Comment {
  return {
    id: row.id,
    taskId: row.taskId,
    whiteboardId: row.whiteboardId ?? null,
    noteId: row.noteId ?? null,
    author: row.author,
    authorId: row.authorId ?? null,
    parentId: row.parentId ?? null,
    body: row.body,
    deleted: row.deleted ?? false,
    createdAt: row.createdAt.toISOString(),
    edited:
      (row.updatedAt ?? row.createdAt).getTime() > row.createdAt.getTime() &&
      !(row.deleted ?? false),
    canEdit: permissions.canEdit,
    canDelete: permissions.canDelete,
  };
}

async function loadTaskDetail(
  taskId: string,
  ownerId: string,
  database: AppDatabase,
): Promise<{ task: TaskDetail; projectId: string | null }> {
  const task = (await fetchTasks(database, { ownerId, taskId }))[0];
  if (!task) throw new ApiError("Task not found.", 404);
  const [taskBoard] = await database
    .select({ projectId: boards.projectId })
    .from(boards)
    .where(eq(boards.id, task.boardId))
    .limit(1);

  const [subtaskRows, commentRows, images, dependencies, dependents, commentContext] =
    await Promise.all([
      database
        .select()
        .from(subtasks)
        .where(eq(subtasks.taskId, taskId))
        .orderBy(asc(subtasks.position), asc(subtasks.createdAt)),
      database
        .select()
        .from(comments)
        .where(eq(comments.taskId, taskId))
        .orderBy(asc(comments.createdAt)),
      fetchTaskImages(taskId, database),
      fetchDependencyInfo(database, taskId, "outgoing"),
      fetchDependencyInfo(database, taskId, "incoming"),
      commentPermissionContext(database, { taskId, whiteboardId: null, noteId: null }),
    ]);

  return {
    task: {
      ...task,
      subtasks: subtaskRows.map(serializeSubtask),
      comments: commentRows.map((row) =>
        serializeComment(row, commentPermissions(row, commentContext)),
      ),
      images,
      dependencies,
      dependents,
    },
    projectId: taskBoard?.projectId ?? null,
  };
}

export async function getTaskDetail(
  taskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  return (await loadTaskDetail(taskId, ownerId, database)).task;
}

const EMPTY_ASSIGNMENT_DIRECTORY: ProjectAssignmentDirectory = {
  shared: false,
  currentUserId: null,
  canAssign: false,
  candidates: [],
  identities: [],
};

/** Task detail plus the cached assignment data needed to render it atomically. */
export async function getTaskDetailView(
  taskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetailResponse> {
  const { task, projectId } = await loadTaskDetail(taskId, ownerId, database);
  const assignment = projectId
    ? await listProjectAssignees(database, projectId, workspaceUserId())
    : EMPTY_ASSIGNMENT_DIRECTORY;
  return { task, assignment };
}

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

/**
 * Public identifier resolution for the API / future MCP tools: exact
 * normalized match first, then a prefix match only when it is unambiguous.
 * Multiple prefix matches return an explicit 409 ambiguity error listing the
 * candidates — never an arbitrary pick.
 */
export async function getTaskByCode(
  input: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  const normalized = normalizeTaskCode(input);
  if (!normalized) throw new ApiError("Task not found.", 404);

  const exact = await database
    .select({ id: tasks.id })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(eq(boards.ownerId, ownerId), eq(tasks.code, normalized)))
    .limit(1);
  if (exact[0]) return getTaskDetail(exact[0].id, ownerId, database);

  const escaped = normalized.replace(/[\\%_]/g, "\\$&");
  const matches = await database
    .select({ id: tasks.id, code: tasks.code, title: tasks.title })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(eq(boards.ownerId, ownerId), sql`${tasks.code} like ${`${escaped}%`} escape '\\'`))
    .limit(10);

  const [onlyMatch] = matches;
  if (matches.length === 1 && onlyMatch?.code) {
    return getTaskDetail(onlyMatch.id, ownerId, database);
  }
  if (matches.length > 1) {
    throw new ApiError("ambiguous_identifier", 409, {
      matches: matches.map((match) => ({
        code: formatTaskCode(String(match.code)),
        taskId: match.id,
        title: match.title,
      })),
    });
  }
  throw new ApiError("Task not found.", 404);
}

export async function createTask(
  boardId: string,
  input: TaskCreateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
  hooks: { afterInsert?: (tx: Transaction) => Promise<void> } = {},
): Promise<TaskDetail> {
  const board = await assertBoardWritable(database, boardId, ownerId);
  const column = await requireColumn(database, input.columnId, ownerId);
  if (column.boardId !== boardId) {
    throw new ApiError("That column does not belong to this space.", 400);
  }

  const labelIds = await assertLabelsAvailable(database, board, ownerId, input.labelIds ?? []);
  const position = await nextTaskPosition(database, input.columnId);
  const id = randomUUID();
  const now = new Date();

  await database.transaction(async (tx) => {
    const code = await assignTaskCodeForCreate(tx, id);
    await tx.insert(tasks).values({
      id,
      code,
      boardId,
      columnId: input.columnId,
      title: input.title,
      description: input.description?.trim() || null,
      priority: input.priority ?? "none",
      complexity: input.complexity ?? null,
      dueDate: input.dueDate ?? null,
      assigneeId: null,
      ownerId: workspaceUserId(),
      position,
      completedAt: column.isDone ? now : null,
      createdAt: now,
      updatedAt: now,
    });

    if (labelIds.length > 0) {
      await tx.insert(taskLabels).values(labelIds.map((labelId) => ({ taskId: id, labelId })));
    }

    await hooks.afterInsert?.(tx);
  });

  return getTaskDetail(id, ownerId, database);
}

export async function updateTask(
  taskId: string,
  input: TaskUpdateInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  const existing = await assertTaskWritable(database, taskId, ownerId);
  const existingBoard = await requireBoard(database, existing.boardId, ownerId);
  if (input.assigneeId !== undefined && input.assigneeId !== existing.assigneeId) {
    if (input.assigneeId !== null) {
      await assertAssigneeEligible(database, existingBoard.projectId, input.assigneeId);
    }
  }
  if (input.ownerId !== undefined && input.ownerId !== existing.ownerId) {
    if (input.ownerId !== null) {
      await assertOwnerEligible(database, existingBoard.projectId, input.ownerId);
    }
  }
  let nextColumnId = existing.columnId;
  let nextPosition = existing.position;
  let completedAt = existing.completedAt;

  if (input.columnId && input.columnId !== existing.columnId) {
    const target = await requireColumn(database, input.columnId, ownerId);
    if (target.boardId !== existing.boardId) {
      throw new ApiError("That column does not belong to this space.", 400);
    }
    nextColumnId = target.id;
    nextPosition = await nextTaskPosition(database, target.id);
    if (target.isDone) {
      completedAt = existing.completedAt ?? new Date();
    } else {
      completedAt = null;
    }
  }

  const labelIds =
    input.labelIds !== undefined
      ? await assertLabelsAvailable(
          database,
          await requireBoard(database, existing.boardId, ownerId),
          ownerId,
          input.labelIds,
        )
      : undefined;

  await database.transaction(async (tx) => {
    await tx
      .update(tasks)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined
          ? { description: input.description?.trim() || null }
          : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.complexity !== undefined ? { complexity: input.complexity } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        columnId: nextColumnId,
        position: nextPosition,
        completedAt,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));

    if (labelIds !== undefined) {
      await tx.delete(taskLabels).where(eq(taskLabels.taskId, taskId));
      if (labelIds.length > 0) {
        await tx.insert(taskLabels).values(labelIds.map((labelId) => ({ taskId, labelId })));
      }
    }
  });

  return getTaskDetail(taskId, ownerId, database);
}

async function resolveBoardMoveTarget(database: AppDatabase, boardId: string, ownerId: string) {
  const targetBoard = await assertBoardWritable(database, boardId, ownerId);
  if (targetBoard.type !== "kanban") {
    throw new ApiError("Tasks can only be moved to Kanban spaces.", 400);
  }

  const targetColumns = await fetchColumns(database, boardId, ownerId);
  const targetColumn =
    targetColumns.find((column) => column.name.toLowerCase() === "to do") ?? targetColumns[0];
  if (!targetColumn) {
    throw new ApiError("The destination space has no columns.", 400);
  }
  return { targetBoard, targetColumn };
}

/**
 * Labels a task keeps when it moves: global labels always travel with the
 * task, project labels only stay while the task stays inside that project,
 * and legacy board labels never leave their space.
 */
async function labelsKeptOnMove(
  database: AppDatabase,
  ownerId: string,
  taskId: string,
  targetBoard: { id: string; projectId: string | null },
): Promise<string[]> {
  const current = await database
    .select({ labelId: taskLabels.labelId })
    .from(taskLabels)
    .where(eq(taskLabels.taskId, taskId));
  if (current.length === 0) return [];
  return availableLabelIds(
    database,
    targetBoard,
    ownerId,
    current.map((row) => row.labelId),
  );
}

/**
 * Moves a task to another Kanban board. The task keeps its title, description,
 * priority, complexity and due date, and its subtasks, comments and images
 * follow because they are task-scoped. Labels survive the move wherever they
 * are available in the destination space's context: global labels always,
 * project labels while the task stays in the project, everything else is
 * dropped. The task lands in the destination board's default column ("To Do",
 * falling back to the first column) at the end of that column.
 */
export async function moveTaskToBoard(
  taskId: string,
  input: TaskMoveInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  const task = await assertTaskWritable(database, taskId, ownerId);
  if (input.boardId === task.boardId) {
    throw new ApiError("The task is already on this space.", 400);
  }

  const { targetBoard, targetColumn } = await resolveBoardMoveTarget(
    database,
    input.boardId,
    ownerId,
  );
  const keptLabelIds = await labelsKeptOnMove(database, ownerId, taskId, targetBoard);
  const position = await nextTaskPosition(database, targetColumn.id);
  const now = new Date();

  await database.transaction(async (tx) => {
    await tx
      .update(tasks)
      .set({
        boardId: input.boardId,
        columnId: targetColumn.id,
        position,
        completedAt: targetColumn.isDone ? now : null,
        updatedAt: now,
      })
      .where(eq(tasks.id, taskId));

    await tx.delete(taskLabels).where(eq(taskLabels.taskId, taskId));
    if (keptLabelIds.length > 0) {
      await tx.insert(taskLabels).values(keptLabelIds.map((labelId) => ({ taskId, labelId })));
    }
  });

  return getTaskDetail(taskId, ownerId, database);
}

/**
 * Moves several tasks to another Kanban board in a single transaction.
 * Validation happens before any write so a bad id, archived space or invalid
 * destination cannot leave a partially moved selection. The tasks land at the
 * end of the destination board's default column in the given order.
 */
async function loadWritableTasks(database: AppDatabase, taskIds: string[], ownerId: string) {
  const rows = await database
    .select({ task: tasks })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(eq(boards.ownerId, ownerId), inArray(tasks.id, taskIds)));
  const taskById = new Map(rows.map((row) => [row.task.id, row.task]));
  if (taskById.size !== taskIds.length) {
    throw new ApiError("Task not found.", 404);
  }

  const sourceBoardIds = new Set(Array.from(taskById.values()).map((task) => task.boardId));
  for (const boardId of sourceBoardIds) {
    await assertBoardWritable(database, boardId, ownerId);
  }
  return taskById;
}

export async function moveTasksToBoard(
  input: TaskBulkMoveInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<string[]> {
  const taskIds = Array.from(new Set(input.taskIds));
  if (taskIds.length === 0) {
    throw new ApiError("Select at least one task.", 400);
  }
  if (taskIds.length !== input.taskIds.length) {
    throw new ApiError("Each task can only be moved once.", 400);
  }

  const taskById = await loadWritableTasks(database, taskIds, ownerId);
  if (taskIds.some((taskId) => taskById.get(taskId)?.boardId === input.boardId)) {
    throw new ApiError("The task is already on this space.", 400);
  }

  const { targetBoard, targetColumn } = await resolveBoardMoveTarget(
    database,
    input.boardId,
    ownerId,
  );
  const labelRows = await database
    .select({ taskId: taskLabels.taskId, labelId: taskLabels.labelId })
    .from(taskLabels)
    .where(inArray(taskLabels.taskId, taskIds));
  const keptByTask = new Map<string, string[]>();
  for (const row of labelRows) {
    const list = keptByTask.get(row.taskId) ?? [];
    list.push(row.labelId);
    keptByTask.set(row.taskId, list);
  }
  for (const taskId of taskIds) {
    const kept = await availableLabelIds(
      database,
      targetBoard,
      ownerId,
      keptByTask.get(taskId) ?? [],
    );
    keptByTask.set(taskId, kept);
  }
  const startPosition = await nextTaskPosition(database, targetColumn.id);
  const now = new Date();

  await database.transaction(async (tx) => {
    for (const [index, taskId] of taskIds.entries()) {
      await tx
        .update(tasks)
        .set({
          boardId: input.boardId,
          columnId: targetColumn.id,
          position: startPosition + index,
          completedAt: targetColumn.isDone ? now : null,
          updatedAt: now,
        })
        .where(eq(tasks.id, taskId));
    }

    await tx.delete(taskLabels).where(inArray(taskLabels.taskId, taskIds));
    const kept = taskIds.flatMap((taskId) =>
      (keptByTask.get(taskId) ?? []).map((labelId) => ({ taskId, labelId })),
    );
    if (kept.length > 0) {
      await tx.insert(taskLabels).values(kept);
    }
  });

  return taskIds;
}

/**
 * Deletes several tasks atomically. Validation happens before the transaction
 * so one bad id, archived board or unauthorized task leaves the whole selection
 * untouched. Child rows follow via foreign-key cascades; image cache and
 * storage cleanup runs afterwards as a best-effort step because the database
 * deletion is already committed and authoritative.
 */
export async function deleteTasks(
  input: TaskBulkDeleteInput,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<string[]> {
  const taskIds = Array.from(new Set(input.taskIds));
  if (taskIds.length === 0) {
    throw new ApiError("Select at least one task.", 400);
  }
  if (taskIds.length !== input.taskIds.length) {
    throw new ApiError("Each task can only be deleted once.", 400);
  }

  const taskById = await loadWritableTasks(database, taskIds, ownerId);
  const imageRows = await database
    .select({ taskId: taskImages.taskId, url: taskImages.url })
    .from(taskImages)
    .where(inArray(taskImages.taskId, taskIds));
  const urlsByBoard = new Map<string, string[]>();
  for (const row of imageRows) {
    const boardId = taskById.get(row.taskId)?.boardId;
    if (!boardId) continue;
    const urls = urlsByBoard.get(boardId) ?? [];
    urls.push(row.url);
    urlsByBoard.set(boardId, urls);
  }

  await database.transaction(async (tx) => {
    await tx.delete(tasks).where(inArray(tasks.id, taskIds));
  });

  // Duplicated tasks share the same URLs, so only unreferenced objects are
  // removed. Cache rows are board-scoped and shared by those duplicates too.
  for (const [boardId, urls] of urlsByBoard) {
    try {
      await cleanupDeletedTaskImages(boardId, urls, database, images);
    } catch (error) {
      console.warn("[masar] could not clean up deleted task images", error);
    }
  }

  return taskIds;
}

export async function deleteTask(
  taskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
  images: SceneImageStorage | null = premiumImageClient(),
): Promise<void> {
  await deleteTasks({ taskIds: [taskId] }, ownerId, database, images);
}

export async function duplicateTask(
  taskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDetail> {
  const source = await assertTaskWritable(database, taskId, ownerId);
  const position = await nextTaskPosition(database, source.columnId);
  const newId = randomUUID();
  const now = new Date();

  const [sourceLabels, sourceSubtasks, sourceImages] = await Promise.all([
    database
      .select({ labelId: taskLabels.labelId })
      .from(taskLabels)
      .where(eq(taskLabels.taskId, taskId)),
    database
      .select()
      .from(subtasks)
      .where(eq(subtasks.taskId, taskId))
      .orderBy(asc(subtasks.position)),
    database
      .select()
      .from(taskImages)
      .where(eq(taskImages.taskId, taskId))
      .orderBy(asc(taskImages.position)),
  ]);

  const title = `${source.title} (copy)`.slice(0, 200);

  await database.transaction(async (tx) => {
    const code = await assignTaskCodeForCreate(tx, newId);
    await tx.insert(tasks).values({
      id: newId,
      code,
      boardId: source.boardId,
      columnId: source.columnId,
      title,
      description: source.description,
      priority: source.priority,
      complexity: source.complexity,
      dueDate: source.dueDate,
      // A duplicate is a new task: never create a fresh assignment to a former
      // or deleted collaborator by copying history.
      assigneeId: null,
      ownerId: workspaceUserId(),
      position,
      completedAt: source.completedAt ? now : null,
      createdAt: now,
      updatedAt: now,
    });

    if (sourceLabels.length > 0) {
      await tx
        .insert(taskLabels)
        .values(sourceLabels.map((row) => ({ taskId: newId, labelId: row.labelId })));
    }

    if (sourceSubtasks.length > 0) {
      await tx.insert(subtasks).values(
        sourceSubtasks.map((row, index) => ({
          id: randomUUID(),
          taskId: newId,
          title: row.title,
          completed: row.completed,
          position: index,
          createdAt: now,
        })),
      );
    }

    if (sourceImages.length > 0) {
      // Copies share the same image URL (and therefore the same R2 object),
      // so delete paths reference-check before removing an object or its
      // local cache entry.
      await tx.insert(taskImages).values(
        sourceImages.map((row) => ({
          id: randomUUID(),
          taskId: newId,
          url: row.url,
          name: row.name,
          position: row.position,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
  });

  return getTaskDetail(newId, ownerId, database);
}

export async function reorderTasks(
  boardId: string,
  input: ReorderTasksInput,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Task[]> {
  await assertBoardWritable(database, boardId, ownerId);
  const [boardColumns, boardTasks] = await Promise.all([
    database.select().from(columns).where(eq(columns.boardId, boardId)),
    database.select().from(tasks).where(eq(tasks.boardId, boardId)),
  ]);
  if (boardColumns.length === 0) throw new ApiError("Space not found.", 404);

  const columnMap = new Map(boardColumns.map((column) => [column.id, column]));
  const taskMap = new Map(boardTasks.map((task) => [task.id, task]));
  const incomingColumns = new Set(input.columns.map((column) => column.columnId));

  if (
    incomingColumns.size !== boardColumns.length ||
    input.columns.some((column) => !columnMap.has(column.columnId))
  ) {
    throw new ApiError("Task order must include every column on the space.", 400);
  }

  const seen = new Set<string>();
  for (const column of input.columns) {
    for (const taskId of column.taskIds) {
      if (!taskMap.has(taskId)) {
        throw new ApiError("A task in the order payload does not exist.", 400);
      }
      if (seen.has(taskId)) {
        throw new ApiError("A task can only appear once in the order payload.", 400);
      }
      seen.add(taskId);
    }
  }

  if (seen.size !== boardTasks.length) {
    throw new ApiError("Task order must include every task on the space exactly once.", 400);
  }

  const now = new Date();
  await database.transaction(async (tx) => {
    for (const columnOrder of input.columns) {
      const targetColumn = columnMap.get(columnOrder.columnId);
      if (!targetColumn) continue;

      for (const [index, taskId] of columnOrder.taskIds.entries()) {
        const existing = taskMap.get(taskId);
        if (!existing) continue;

        const completedAt = targetColumn.isDone ? (existing.completedAt ?? now) : null;
        // A task drag rewrites the whole order payload, but only the moved
        // task and tasks whose positions genuinely shifted need a local write
        // (and therefore a sync change).
        if (
          existing.columnId === targetColumn.id &&
          existing.position === index &&
          (existing.completedAt?.getTime() ?? null) === (completedAt?.getTime() ?? null)
        ) {
          continue;
        }

        await tx
          .update(tasks)
          .set({
            columnId: targetColumn.id,
            position: index,
            completedAt,
            updatedAt: now,
          })
          .where(eq(tasks.id, taskId));
      }
    }
  });

  return fetchTasks(database, { ownerId, boardId });
}
