import { and, asc, count, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import {
  boards,
  columns,
  comments,
  folders,
  labels,
  notes,
  projects,
  subtasks,
  taskDependencies,
  taskImages,
  taskLabels,
  tasks,
  type BoardRow,
  type FolderRow,
  type ProjectRow,
  type TaskRow,
} from "@/db/schema";
import { ApiError } from "@/lib/api";
import { assertMemberWritable, isProjectShared } from "@/lib/server/collaboration";
import type {
  BoardColumn,
  BoardSummary,
  FolderSummary,
  Label,
  NoteFormat,
  ProjectSummary,
  Task,
  TaskAssignee,
} from "@/lib/types";
import { assigneeLookupKey, resolveTaskAssignees } from "@/lib/server/assignees";
import type { BoardType, LabelColor, Priority, TaskComplexity } from "@/lib/constants";
import { formatTaskCode } from "@/lib/server/task-codes";

function ownedBoardIds(database: AppDatabase, ownerId: string) {
  return database.select({ id: boards.id }).from(boards).where(eq(boards.ownerId, ownerId));
}

function normalizeNoteFormat(format: string | null | undefined): NoteFormat {
  return format === "markdown" ? "markdown" : "rich";
}

export function serializeBoard(
  row: BoardRow,
  counts: {
    taskCount: number;
    doneCount: number;
    columnCount: number;
    noteFormat?: NoteFormat | null;
  },
): BoardSummary {
  return {
    id: row.id,
    projectId: row.projectId,
    folderId: row.folderId,
    type: row.type as BoardType,
    name: row.name,
    description: row.description,
    rememberViewport: row.rememberViewport,
    noteFormat: row.type === "note" ? normalizeNoteFormat(counts.noteFormat) : null,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    taskCount: counts.taskCount,
    doneCount: counts.doneCount,
    columnCount: counts.columnCount,
  };
}

export function serializeFolder(row: FolderRow): FolderSummary {
  return {
    id: row.id,
    projectId: row.projectId,
    parentId: row.parentId,
    name: row.name,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeProject(
  row: ProjectRow,
  counts: {
    boardCount: number;
    kanbanCount: number;
    whiteboardCount: number;
    noteCount: number;
    taskCount: number;
    doneCount: number;
  },
): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    position: row.position,
    archived: row.archived,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    boardCount: counts.boardCount,
    kanbanCount: counts.kanbanCount,
    whiteboardCount: counts.whiteboardCount,
    noteCount: counts.noteCount,
    taskCount: counts.taskCount,
    doneCount: counts.doneCount,
  };
}

export function serializeColumn(row: {
  id: string;
  boardId: string;
  name: string;
  position: number;
  isDone: boolean;
  createdAt: Date;
  updatedAt: Date;
}): BoardColumn {
  return {
    id: row.id,
    boardId: row.boardId,
    name: row.name,
    position: row.position,
    isDone: row.isDone,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeLabel(row: {
  id: string;
  boardId: string | null;
  projectId: string | null;
  name: string;
  color: string;
  createdAt: Date;
}): Label {
  return {
    id: row.id,
    boardId: row.boardId,
    projectId: row.projectId,
    name: row.name,
    color: row.color as LabelColor,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeTask(
  row: TaskRow,
  labelIds: string[],
  counts: {
    subtaskCount: number;
    subtaskDoneCount: number;
    commentCount: number;
    imageCount: number;
  },
  blocked: { isBlocked: boolean; waitingOnCount: number },
  assignee: TaskAssignee | null,
  owner: TaskAssignee | null,
): Task {
  return {
    id: row.id,
    code: row.code ? formatTaskCode(row.code) : null,
    boardId: row.boardId,
    columnId: row.columnId,
    title: row.title,
    description: row.description,
    priority: row.priority as Priority,
    complexity: row.complexity as TaskComplexity | null,
    dueDate: row.dueDate,
    assigneeId: row.assigneeId,
    assignee,
    ownerId: row.ownerId,
    owner,
    position: row.position,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    labelIds,
    subtaskCount: counts.subtaskCount,
    subtaskDoneCount: counts.subtaskDoneCount,
    commentCount: counts.commentCount,
    imageCount: counts.imageCount,
    isBlocked: blocked.isBlocked,
    waitingOnCount: blocked.waitingOnCount,
  };
}

export async function fetchBoardSummaries(
  database: AppDatabase,
  ownerId: string,
): Promise<BoardSummary[]> {
  const boardRows = await database
    .select()
    .from(boards)
    .where(eq(boards.ownerId, ownerId))
    .orderBy(
      asc(boards.projectId),
      asc(boards.folderId),
      asc(boards.position),
      asc(boards.createdAt),
    );

  if (boardRows.length === 0) return [];
  const boardIds = boardRows.map((row) => row.id);
  const noteBoardIds = boardRows.filter((row) => row.type === "note").map((row) => row.id);

  const [taskCounts, doneCounts, columnCounts, noteFormats] = await Promise.all([
    database
      .select({ boardId: tasks.boardId, value: count() })
      .from(tasks)
      .where(inArray(tasks.boardId, boardIds))
      .groupBy(tasks.boardId),
    database
      .select({ boardId: tasks.boardId, value: count() })
      .from(tasks)
      .innerJoin(columns, eq(tasks.columnId, columns.id))
      .where(and(eq(columns.isDone, true), inArray(tasks.boardId, boardIds)))
      .groupBy(tasks.boardId),
    database
      .select({ boardId: columns.boardId, value: count() })
      .from(columns)
      .where(inArray(columns.boardId, boardIds))
      .groupBy(columns.boardId),
    noteBoardIds.length > 0
      ? database
          .select({ boardId: notes.boardId, format: notes.format })
          .from(notes)
          .where(inArray(notes.boardId, noteBoardIds))
      : Promise.resolve([] as Array<{ boardId: string; format: string }>),
  ]);

  const taskMap = new Map(taskCounts.map((row) => [row.boardId, row.value]));
  const doneMap = new Map(doneCounts.map((row) => [row.boardId, row.value]));
  const columnMap = new Map(columnCounts.map((row) => [row.boardId, row.value]));
  const noteFormatMap = new Map(
    noteFormats.map((row) => [row.boardId, normalizeNoteFormat(row.format)]),
  );

  return boardRows.map((row) =>
    serializeBoard(row, {
      taskCount: taskMap.get(row.id) ?? 0,
      doneCount: doneMap.get(row.id) ?? 0,
      columnCount: columnMap.get(row.id) ?? 0,
      noteFormat: row.type === "note" ? (noteFormatMap.get(row.id) ?? "rich") : null,
    }),
  );
}

export async function fetchFolderSummaries(
  database: AppDatabase,
  ownerId: string,
  projectId?: string,
): Promise<FolderSummary[]> {
  const conditions = [eq(folders.ownerId, ownerId)];
  if (projectId) conditions.push(eq(folders.projectId, projectId));

  const rows = await database
    .select()
    .from(folders)
    .where(and(...conditions))
    .orderBy(
      asc(folders.projectId),
      asc(folders.parentId),
      asc(folders.position),
      asc(folders.createdAt),
    );
  return rows.map(serializeFolder);
}

export async function fetchBoardSummary(
  database: AppDatabase,
  boardId: string,
  ownerId: string,
): Promise<BoardSummary | null> {
  const [row] = await database
    .select()
    .from(boards)
    .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) return null;

  const [[taskRow], [doneRow], [columnRow], [noteRow]] = await Promise.all([
    database.select({ value: count() }).from(tasks).where(eq(tasks.boardId, boardId)),
    database
      .select({ value: count() })
      .from(tasks)
      .innerJoin(columns, eq(tasks.columnId, columns.id))
      .where(and(eq(tasks.boardId, boardId), eq(columns.isDone, true))),
    database.select({ value: count() }).from(columns).where(eq(columns.boardId, boardId)),
    row.type === "note"
      ? database
          .select({ format: notes.format })
          .from(notes)
          .where(eq(notes.boardId, boardId))
          .limit(1)
      : Promise.resolve([] as Array<{ format: string }>),
  ]);

  return serializeBoard(row, {
    taskCount: taskRow?.value ?? 0,
    doneCount: doneRow?.value ?? 0,
    columnCount: columnRow?.value ?? 0,
    noteFormat: row.type === "note" ? normalizeNoteFormat(noteRow?.format) : null,
  });
}

export async function fetchColumns(
  database: AppDatabase,
  boardId: string,
  ownerId: string,
): Promise<BoardColumn[]> {
  const rows = await database
    .select()
    .from(columns)
    .where(
      and(eq(columns.boardId, boardId), inArray(columns.boardId, ownedBoardIds(database, ownerId))),
    )
    .orderBy(asc(columns.position), asc(columns.createdAt));
  return rows.map(serializeColumn);
}

/**
 * Labels available in a space's context: global labels, labels of the space's
 * project, and legacy labels still scoped to the space itself. Ordered by
 * scope (global first) and then creation time so grouping stays stable.
 */
export async function fetchAvailableLabels(
  database: AppDatabase,
  board: { id: string; projectId: string | null },
  ownerId: string,
): Promise<Label[]> {
  const shared = board.projectId ? await isProjectShared(database, board.projectId) : false;
  const conditions = [];
  if (!shared) {
    conditions.push(
      and(eq(labels.ownerId, ownerId), isNull(labels.boardId), isNull(labels.projectId)),
    );
  }
  if (board.projectId) {
    conditions.push(
      and(
        ...(shared ? [] : [eq(labels.ownerId, ownerId)]),
        isNull(labels.boardId),
        eq(labels.projectId, board.projectId),
      ),
    );
  }
  conditions.push(
    and(...(shared ? [] : [eq(labels.ownerId, ownerId)]), eq(labels.boardId, board.id)),
  );
  const rows = await database
    .select()
    .from(labels)
    .where(or(...conditions))
    .orderBy(
      sql`case when ${labels.boardId} is null and ${labels.projectId} is null then 0 when ${labels.projectId} is not null then 1 else 2 end`,
      asc(labels.createdAt),
    );
  return rows.map(serializeLabel);
}

export async function fetchTasks(
  database: AppDatabase,
  options: { ownerId: string; boardId?: string; taskId?: string },
): Promise<Task[]> {
  const conditions = [inArray(tasks.boardId, ownedBoardIds(database, options.ownerId))];
  if (options.boardId) conditions.push(eq(tasks.boardId, options.boardId));
  if (options.taskId) conditions.push(eq(tasks.id, options.taskId));

  const rowResults = await database
    .select({ task: tasks, projectId: boards.projectId })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(...conditions))
    .orderBy(asc(tasks.columnId), asc(tasks.position), asc(tasks.createdAt));

  if (rowResults.length === 0) return [];
  const rows = rowResults.map((row) => row.task);
  const ids = rows.map((row) => row.id);
  const people = await resolveTaskAssignees(
    database,
    rowResults.flatMap((row) => {
      const refs: Array<{ projectId: string | null; assigneeId: string }> = [];
      if (row.task.assigneeId) {
        refs.push({ projectId: row.projectId, assigneeId: row.task.assigneeId });
      }
      if (row.task.ownerId) {
        refs.push({ projectId: row.projectId, assigneeId: row.task.ownerId });
      }
      return refs;
    }),
  );

  const [labelRows, subtaskRows, commentRows, imageRows, blockedRows] = await Promise.all([
    database
      .select({ taskId: taskLabels.taskId, labelId: taskLabels.labelId })
      .from(taskLabels)
      .where(inArray(taskLabels.taskId, ids)),
    database
      .select({
        taskId: subtasks.taskId,
        total: count(),
        done: sql<number>`sum(case when ${subtasks.completed} = 1 then 1 else 0 end)`.mapWith(
          Number,
        ),
      })
      .from(subtasks)
      .where(inArray(subtasks.taskId, ids))
      .groupBy(subtasks.taskId),
    database
      .select({ taskId: comments.taskId, total: count() })
      .from(comments)
      .where(inArray(comments.taskId, ids))
      .groupBy(comments.taskId),
    database
      .select({ taskId: taskImages.taskId, total: count() })
      .from(taskImages)
      .where(inArray(taskImages.taskId, ids))
      .groupBy(taskImages.taskId),
    database
      .select({
        taskId: taskDependencies.taskId,
        waiting: count(),
      })
      .from(taskDependencies)
      .innerJoin(tasks, eq(taskDependencies.dependsOnTaskId, tasks.id))
      .innerJoin(columns, eq(tasks.columnId, columns.id))
      .where(
        and(
          inArray(taskDependencies.taskId, ids),
          eq(columns.isDone, false),
          isNull(tasks.completedAt),
        ),
      )
      .groupBy(taskDependencies.taskId),
  ]);

  const labelsByTask = new Map<string, string[]>();
  for (const row of labelRows) {
    const list = labelsByTask.get(row.taskId) ?? [];
    list.push(row.labelId);
    labelsByTask.set(row.taskId, list);
  }
  const subtaskMap = new Map(subtaskRows.map((row) => [row.taskId, row]));
  const commentMap = new Map(commentRows.map((row) => [row.taskId, row.total]));
  const imageMap = new Map(imageRows.map((row) => [row.taskId, row.total]));
  const waitingMap = new Map(blockedRows.map((row) => [row.taskId, row.waiting]));

  return rowResults.map(({ task: row, projectId }) => {
    const subtask = subtaskMap.get(row.id);
    const waitingOnCount = row.completedAt === null ? (waitingMap.get(row.id) ?? 0) : 0;
    return serializeTask(
      row,
      labelsByTask.get(row.id) ?? [],
      {
        subtaskCount: subtask?.total ?? 0,
        subtaskDoneCount: subtask?.done ?? 0,
        commentCount: commentMap.get(row.id) ?? 0,
        imageCount: imageMap.get(row.id) ?? 0,
      },
      {
        isBlocked: waitingOnCount > 0,
        waitingOnCount,
      },
      row.assigneeId ? (people.get(assigneeLookupKey(projectId, row.assigneeId)) ?? null) : null,
      row.ownerId ? (people.get(assigneeLookupKey(projectId, row.ownerId)) ?? null) : null,
    );
  });
}

export async function requireBoard(
  database: AppDatabase,
  boardId: string,
  ownerId: string,
): Promise<BoardRow> {
  const [row] = await database
    .select()
    .from(boards)
    .where(and(eq(boards.id, boardId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Space not found.", 404);
  return row;
}

export async function requireProject(
  database: AppDatabase,
  projectId: string,
  ownerId: string,
): Promise<ProjectRow> {
  const [row] = await database
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Project not found.", 404);
  return row;
}

export async function requireFolder(
  database: AppDatabase,
  folderId: string,
  ownerId: string,
): Promise<FolderRow> {
  const [row] = await database
    .select()
    .from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Folder not found.", 404);
  return row;
}

export function assertProjectWritable(project: ProjectRow): void {
  if (project.archived) {
    throw new ApiError("This project is archived. Restore it to make changes.", 409);
  }
}

/**
 * Archived check plus the local viewer-role gate for premium mirrors. The
 * premium API is the authority; this keeps the local database from accepting
 * edits a shared-project viewer cannot push. `commentsOnly` lets comments
 * through — viewers may comment.
 */
export async function assertProjectEditableByMember(
  database: AppDatabase,
  project: ProjectRow,
  commentsOnly = false,
): Promise<void> {
  assertProjectWritable(project);
  await assertMemberWritable(database, project.id, commentsOnly);
}

export async function assertBoardWritable(
  database: AppDatabase,
  boardId: string,
  ownerId: string,
  options: { commentsOnly?: boolean } = {},
): Promise<BoardRow> {
  const board = await requireBoard(database, boardId, ownerId);
  if (board.projectId) {
    const project = await requireProject(database, board.projectId, ownerId);
    await assertProjectEditableByMember(database, project, options.commentsOnly);
  }
  return board;
}

export async function assertTaskWritable(
  database: AppDatabase,
  taskId: string,
  ownerId: string,
  options: { commentsOnly?: boolean } = {},
): Promise<TaskRow> {
  const task = await requireTask(database, taskId, ownerId);
  await assertBoardWritable(database, task.boardId, ownerId, options);
  return task;
}

export async function assertSubtaskWritable(
  database: AppDatabase,
  subtaskId: string,
  ownerId: string,
) {
  const subtask = await requireSubtask(database, subtaskId, ownerId);
  await assertTaskWritable(database, subtask.taskId, ownerId);
  return subtask;
}

export async function assertCommentWritable(
  database: AppDatabase,
  commentId: string,
  ownerId: string,
) {
  const comment = await requireComment(database, commentId, ownerId);
  // Comments are open to viewers: only the author-only checks in the comment
  // service restrict mutations here.
  const options = { commentsOnly: true };
  if (comment.taskId) {
    await assertTaskWritable(database, comment.taskId, ownerId, options);
  } else if (comment.whiteboardId) {
    await assertBoardWritable(database, comment.whiteboardId, ownerId, options);
  } else if (comment.noteId) {
    await assertBoardWritable(database, comment.noteId, ownerId, options);
  }
  return comment;
}

export async function fetchProjectSummaries(
  database: AppDatabase,
  ownerId: string,
): Promise<ProjectSummary[]> {
  const projectRows = await database
    .select()
    .from(projects)
    .where(eq(projects.ownerId, ownerId))
    .orderBy(asc(projects.position), asc(projects.createdAt));
  if (projectRows.length === 0) return [];

  const boardRows = await database
    .select({
      id: boards.id,
      projectId: boards.projectId,
      type: boards.type,
    })
    .from(boards)
    .where(eq(boards.ownerId, ownerId));

  const projectCounts = new Map<
    string,
    {
      boardCount: number;
      kanbanCount: number;
      whiteboardCount: number;
      noteCount: number;
      taskCount: number;
      doneCount: number;
    }
  >();
  for (const board of boardRows) {
    if (!board.projectId) continue;
    const current = projectCounts.get(board.projectId) ?? {
      boardCount: 0,
      kanbanCount: 0,
      whiteboardCount: 0,
      noteCount: 0,
      taskCount: 0,
      doneCount: 0,
    };
    current.boardCount += 1;
    if (board.type === "whiteboard") current.whiteboardCount += 1;
    else if (board.type === "note") current.noteCount += 1;
    else current.kanbanCount += 1;
    projectCounts.set(board.projectId, current);
  }

  if (boardRows.length > 0) {
    const taskRows = await database
      .select({
        boardId: tasks.boardId,
        total: count(),
        done: sql<number>`sum(case when ${columns.isDone} = 1 then 1 else 0 end)`.mapWith(Number),
      })
      .from(tasks)
      .innerJoin(columns, eq(tasks.columnId, columns.id))
      .where(
        inArray(
          tasks.boardId,
          boardRows.map((board) => board.id),
        ),
      )
      .groupBy(tasks.boardId);

    const boardProject = new Map(boardRows.map((board) => [board.id, board.projectId]));
    for (const row of taskRows) {
      const projectId = boardProject.get(row.boardId);
      if (!projectId) continue;
      const current = projectCounts.get(projectId);
      if (!current) continue;
      current.taskCount += Number(row.total);
      current.doneCount += Number(row.done ?? 0);
    }
  }

  return projectRows.map((row) =>
    serializeProject(
      row,
      projectCounts.get(row.id) ?? {
        boardCount: 0,
        kanbanCount: 0,
        whiteboardCount: 0,
        noteCount: 0,
        taskCount: 0,
        doneCount: 0,
      },
    ),
  );
}

export async function requireColumn(database: AppDatabase, columnId: string, ownerId: string) {
  const [row] = await database
    .select({ column: columns })
    .from(columns)
    .innerJoin(boards, eq(columns.boardId, boards.id))
    .where(and(eq(columns.id, columnId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Column not found.", 404);
  return row.column;
}

export async function requireTask(
  database: AppDatabase,
  taskId: string,
  ownerId: string,
): Promise<TaskRow> {
  const [row] = await database
    .select({ task: tasks })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(eq(tasks.id, taskId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Task not found.", 404);
  return row.task;
}

export async function requireLabel(database: AppDatabase, labelId: string, ownerId: string) {
  const [row] = await database
    .select({ label: labels })
    .from(labels)
    .where(eq(labels.id, labelId))
    .limit(1);
  if (!row) throw new ApiError("Label not found.", 404);
  const label = row.label;
  if (label.ownerId === ownerId) return label;
  if (label.projectId) {
    await requireProject(database, label.projectId, ownerId);
    return label;
  }
  if (label.boardId) {
    await requireBoard(database, label.boardId, ownerId);
    return label;
  }
  throw new ApiError("Label not found.", 404);
}

export async function requireSubtask(database: AppDatabase, subtaskId: string, ownerId: string) {
  const [row] = await database
    .select({ subtask: subtasks })
    .from(subtasks)
    .innerJoin(tasks, eq(subtasks.taskId, tasks.id))
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .where(and(eq(subtasks.id, subtaskId), eq(boards.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new ApiError("Subtask not found.", 404);
  return row.subtask;
}

export async function requireComment(database: AppDatabase, commentId: string, ownerId: string) {
  const [row] = await database
    .select({ comment: comments })
    .from(comments)
    .where(eq(comments.id, commentId))
    .limit(1);
  if (!row) throw new ApiError("Comment not found.", 404);
  const comment = row.comment;
  if (comment.taskId) {
    await requireTask(database, comment.taskId, ownerId);
  } else if (comment.whiteboardId) {
    await requireBoard(database, comment.whiteboardId, ownerId);
  } else if (comment.noteId) {
    await requireBoard(database, comment.noteId, ownerId);
  } else {
    throw new ApiError("Comment not found.", 404);
  }
  return comment;
}

export function isUniqueConstraintError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();

  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error && /unique constraint failed/i.test(current.message)) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }

  return false;
}

export async function nextTaskPosition(database: AppDatabase, columnId: string): Promise<number> {
  const [row] = await database
    .select({ value: sql<number>`coalesce(max(${tasks.position}), -1)` })
    .from(tasks)
    .where(eq(tasks.columnId, columnId));
  return (row?.value ?? -1) + 1;
}

export async function nextColumnPosition(database: AppDatabase, boardId: string): Promise<number> {
  const [row] = await database
    .select({ value: sql<number>`coalesce(max(${columns.position}), -1)` })
    .from(columns)
    .where(eq(columns.boardId, boardId));
  return (row?.value ?? -1) + 1;
}

export async function nextProjectPosition(database: AppDatabase, ownerId: string): Promise<number> {
  const [row] = await database
    .select({ value: sql<number>`coalesce(max(${projects.position}), -1)` })
    .from(projects)
    .where(eq(projects.ownerId, ownerId));
  return (row?.value ?? -1) + 1;
}

export async function nextBoardPositionInProject(
  database: AppDatabase,
  projectId: string,
  folderId: string | null = null,
): Promise<number> {
  const [row] = await database
    .select({ value: sql<number>`coalesce(max(${boards.position}), -1)` })
    .from(boards)
    .where(
      and(
        eq(boards.projectId, projectId),
        folderId ? eq(boards.folderId, folderId) : isNull(boards.folderId),
      ),
    );
  return (row?.value ?? -1) + 1;
}

export async function nextFolderPosition(
  database: AppDatabase,
  projectId: string,
  parentId: string | null = null,
): Promise<number> {
  const [row] = await database
    .select({ value: sql<number>`coalesce(max(${folders.position}), -1)` })
    .from(folders)
    .where(
      and(
        eq(folders.projectId, projectId),
        parentId ? eq(folders.parentId, parentId) : isNull(folders.parentId),
      ),
    );
  return (row?.value ?? -1) + 1;
}

/**
 * Ids from `candidateIds` that are available in the given space's context
 * (global labels, the space's project labels, and its legacy board labels).
 */
export async function availableLabelIds(
  database: AppDatabase,
  board: { id: string; projectId: string | null },
  ownerId: string,
  candidateIds: string[],
): Promise<string[]> {
  const unique = Array.from(new Set(candidateIds));
  if (unique.length === 0) return [];
  const shared = board.projectId ? await isProjectShared(database, board.projectId) : false;
  const conditions = [];
  if (!shared) {
    conditions.push(
      and(eq(labels.ownerId, ownerId), isNull(labels.boardId), isNull(labels.projectId)),
    );
  }
  if (board.projectId) {
    conditions.push(
      and(
        ...(shared ? [] : [eq(labels.ownerId, ownerId)]),
        isNull(labels.boardId),
        eq(labels.projectId, board.projectId),
      ),
    );
  }
  conditions.push(
    and(...(shared ? [] : [eq(labels.ownerId, ownerId)]), eq(labels.boardId, board.id)),
  );
  const rows = await database
    .select({ id: labels.id })
    .from(labels)
    .where(and(inArray(labels.id, unique), or(...conditions)));
  const available = new Set(rows.map((row) => row.id));
  return unique.filter((id) => available.has(id));
}

/** Asserts every label id belongs to the space's context (global, project, or legacy). */
export async function assertLabelsAvailable(
  database: AppDatabase,
  board: { id: string; projectId: string | null },
  ownerId: string,
  labelIds: string[],
): Promise<string[]> {
  const unique = Array.from(new Set(labelIds));
  if (unique.length === 0) return [];
  const available = await availableLabelIds(database, board, ownerId, unique);
  if (available.length !== unique.length) {
    throw new ApiError("One or more labels are not available in this space.", 400);
  }
  return unique;
}
