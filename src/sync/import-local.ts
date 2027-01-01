import { createClient, type Client, type Row, type Transaction } from "@libsql/client";

import { getClient } from "@/db";
import { ApiError } from "@/lib/api";
import { LOCAL_USER_ID } from "@/lib/server/desktop";
import { availableTaskCode, isTaskCode } from "@/lib/server/task-codes";

export interface ImportLocalResult {
  boards: number;
  tasks: number;
  /** Dependency edges copied; dangling or cycle-forming edges are skipped. */
  dependencies: number;
  /** Imported task identifiers extended to stay unique in this workspace. */
  codesAdjusted: number;
}

/**
 * FK-safe copy order. Each entry maps a workspace table to the columns copied
 * from the local database. `task_labels` has no id column; the other tables
 * keep their original ids so a repeated import is a no-op.
 */
const TABLES = [
  {
    table: "projects",
    columns: "id, owner_id, name, position, archived, archived_at, created_at, updated_at",
  },
  {
    table: "folders",
    columns: "id, owner_id, project_id, parent_id, name, position, created_at, updated_at",
  },
  {
    table: "boards",
    columns:
      "id, owner_id, project_id, folder_id, type, name, description, position, created_at, updated_at",
  },
  {
    table: "columns",
    columns: "id, board_id, name, position, is_done, created_at, updated_at",
  },
  {
    table: "labels",
    columns: "id, owner_id, board_id, project_id, name, color, created_at, updated_at",
  },
  {
    table: "tasks",
    columns:
      "id, code, board_id, column_id, title, description, priority, complexity, due_date, assignee, assignee_id, owner_id, position, completed_at, created_at, updated_at",
  },
  {
    table: "task_images",
    columns: "id, task_id, url, name, position, created_at, updated_at",
  },
  { table: "task_labels", columns: "task_id, label_id" },
  {
    table: "subtasks",
    columns: "id, task_id, title, completed, position, created_at, updated_at",
  },
  {
    table: "comments",
    columns:
      "id, task_id, whiteboard_id, note_id, author, author_id, parent_id, body, deleted, edited, created_at, updated_at",
  },
  {
    table: "whiteboards",
    columns: "board_id, scene, updated_at",
  },
  {
    table: "notes",
    columns: "board_id, document, updated_at",
  },
] as const;

/**
 * Copy parent folders before their children so the self-referencing foreign key
 * holds during import. Normal workspaces contain no cycles; corrupt rows are
 * emitted in map order rather than dropped.
 */
function orderFoldersParentFirst(rows: Row[]): Row[] {
  const remaining = new Map(rows.map((row) => [String(row.id), row]));
  const ordered: Row[] = [];
  while (remaining.size > 0) {
    let progressed = false;
    for (const [id, row] of remaining) {
      const parentId = row.parent_id == null ? null : String(row.parent_id);
      if (parentId === null || !remaining.has(parentId)) {
        ordered.push(row);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      ordered.push(...remaining.values());
      break;
    }
  }
  return ordered;
}

async function copyTable(
  source: Client,
  target: Transaction,
  table: string,
  columns: string,
): Promise<number> {
  const result = await source.execute(`select ${columns} from ${table}`);
  const rows = result.rows;
  if (rows.length === 0) return 0;
  const ordered = table === "folders" ? orderFoldersParentFirst(rows) : rows;

  const cols = columns.split(", ").map((column) => column.trim());
  const placeholders = cols.map(() => "?").join(", ");

  for (const row of ordered) {
    const values = cols.map((column) =>
      column === "owner_id" ? LOCAL_USER_ID : (row[column] ?? null),
    );
    await target.execute({
      sql: `insert or ignore into ${table} (${cols.join(", ")}) values (${placeholders})`,
      args: values,
    });
  }
  return rows.length;
}

/**
 * Tasks are copied separately from the generic table list because their public
 * `code` has a unique index: an incoming task whose code is already taken in
 * the mirror is deterministically extended — existing mirror identifiers are
 * never re-coded — and the adjustment is reported. Missing codes (pre-backfill
 * sources) are derived the same way. Rows keep their ids so a repeated import
 * is a no-op that reports no adjustments.
 */
async function copyTasks(
  source: Client,
  target: Transaction,
): Promise<{ copied: number; codesAdjusted: number }> {
  const columns =
    "id, code, board_id, column_id, title, description, priority, complexity, due_date, assignee, assignee_id, owner_id, position, completed_at, created_at, updated_at";
  const result = await source.execute(`select ${columns} from tasks order by id`);
  const rows = result.rows;
  if (rows.length === 0) return { copied: 0, codesAdjusted: 0 };

  const targetTasks = await target.execute("select id, code from tasks");
  const existingIds = new Set(targetTasks.rows.map((row) => String(row.id)));
  const takenCodes = new Set<string>();
  for (const row of targetTasks.rows) {
    if (row.code !== null && row.code !== undefined) takenCodes.add(String(row.code));
  }

  const cols = columns.split(", ").map((column) => column.trim());
  const placeholders = cols.map(() => "?").join(", ");
  let codesAdjusted = 0;

  for (const row of rows) {
    const id = String(row.id);
    if (existingIds.has(id)) continue;

    const requested = isTaskCode(row.code) ? row.code : null;
    let code = requested;
    if (code === null || takenCodes.has(code)) {
      code = availableTaskCode(id, takenCodes);
      codesAdjusted += 1;
    }
    takenCodes.add(code);
    existingIds.add(id);

    const values = cols.map((column) => {
      if (column === "code") return code;
      return row[column] ?? null;
    });
    await target.execute({
      sql: `insert or ignore into tasks (${cols.join(", ")}) values (${placeholders})`,
      args: values,
    });
  }
  return { copied: rows.length, codesAdjusted };
}

/** Would adding the edge `taskId → start` close a cycle in this graph? */
function wouldCycle(dependsOn: Map<string, Set<string>>, taskId: string, start: string): boolean {
  const queue = [start];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (id === taskId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const next of dependsOn.get(id) ?? []) queue.push(next);
  }
  return false;
}

/**
 * Dependency edges are copied separately from the generic table list: an edge
 * whose endpoint task did not make it into the mirror (legacy or corrupt
 * source) must not abort the import on an FK violation, and an edge that would
 * close a cycle against the mirror's existing graph must not be imported.
 * Rows keep their ids, so a repeated import is a no-op.
 */
async function copyTaskDependencies(source: Client, target: Transaction): Promise<number> {
  const result = await source.execute("select task_id, depends_on_task_id from task_dependencies");
  if (result.rows.length === 0) return 0;

  const targetTasks = await target.execute({ sql: "select id from tasks", args: [] });
  const existing = new Set(targetTasks.rows.map((row) => String(row.id)));

  const targetEdges = await target.execute({
    sql: "select task_id, depends_on_task_id from task_dependencies",
    args: [],
  });
  const dependsOn = new Map<string, Set<string>>();
  for (const row of targetEdges.rows) {
    const list = dependsOn.get(String(row.task_id)) ?? new Set<string>();
    list.add(String(row.depends_on_task_id));
    dependsOn.set(String(row.task_id), list);
  }

  let imported = 0;
  for (const row of result.rows) {
    const taskId = String(row.task_id);
    const dependsOnTaskId = String(row.depends_on_task_id);
    if (!existing.has(taskId) || !existing.has(dependsOnTaskId)) continue;
    if (taskId === dependsOnTaskId) continue;
    if (dependsOn.get(taskId)?.has(dependsOnTaskId)) continue;
    if (wouldCycle(dependsOn, taskId, dependsOnTaskId)) continue;

    await target.execute({
      sql: "insert into task_dependencies (task_id, depends_on_task_id) values (?, ?)",
      args: [taskId, dependsOnTaskId],
    });
    const list = dependsOn.get(taskId) ?? new Set<string>();
    list.add(dependsOnTaskId);
    dependsOn.set(taskId, list);
    imported += 1;
  }
  return imported;
}

/**
 * The only sanctioned path for local data to enter a cloud workspace, and
 * always an explicit user action; background sync never reads the local
 * database. Rows keep their ids so a repeated import is a no-op, and the sync
 * triggers queue them for the next push.
 */
export async function importLocalWorkspace(localDatabaseUrl: string): Promise<ImportLocalResult> {
  const target = getClient();
  let source: Client;
  try {
    source = createClient({ url: localDatabaseUrl });
  } catch {
    throw new ApiError(
      "Could not open the local workspace. Open the local workspace once, then import again.",
      409,
    );
  }
  let boards = 0;
  let tasks = 0;
  let dependencies = 0;
  let codesAdjusted = 0;

  try {
    const tx = await target.transaction("write");
    try {
      for (const { table, columns } of TABLES) {
        if (table === "tasks") {
          const copied = await copyTasks(source, tx);
          tasks = copied.copied;
          codesAdjusted = copied.codesAdjusted;
          continue;
        }
        const copied = await copyTable(source, tx, table, columns);
        if (table === "boards") boards = copied;
      }
      // Edges last: both endpoint tasks must already exist in the mirror.
      dependencies = await copyTaskDependencies(source, tx);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    } finally {
      tx.close();
    }
    return { boards, tasks, dependencies, codesAdjusted };
  } catch {
    throw new ApiError(
      "Could not read the local workspace. Open the local workspace once, then import again.",
      409,
    );
  } finally {
    source.close();
  }
}
