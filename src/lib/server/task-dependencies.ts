import { and, asc, eq, ne, not, inArray, or, sql } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, columns, projects, taskDependencies, tasks } from "@/db/schema";
import { ApiError } from "@/lib/api";
import { normalizeTaskCode } from "@/lib/server/task-codes";
import type { TaskDependencyCandidate, TaskDependencyInfo } from "@/lib/types";
import { assertTaskWritable, requireProject, requireTask } from "./queries";

export interface TaskDependency {
  taskId: string;
  dependsOnTaskId: string;
}

const CANDIDATE_LIMIT = 20;

/**
 * The tasks on the other end of a task's dependency edges, with board/column/
 * project context. `outgoing` lists what the task depends on; `incoming`
 * lists what depends on the task (blocked by).
 */
export async function fetchDependencyInfo(
  database: AppDatabase,
  taskId: string,
  direction: "outgoing" | "incoming",
): Promise<TaskDependencyInfo[]> {
  const anchor =
    direction === "outgoing" ? taskDependencies.taskId : taskDependencies.dependsOnTaskId;
  const other =
    direction === "outgoing" ? taskDependencies.dependsOnTaskId : taskDependencies.taskId;

  const rows = await database
    .select({
      taskId: tasks.id,
      title: tasks.title,
      boardId: boards.id,
      boardName: boards.name,
      columnName: columns.name,
      projectName: projects.name,
      done: columns.isDone,
    })
    .from(taskDependencies)
    .innerJoin(tasks, eq(tasks.id, other))
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .innerJoin(columns, eq(tasks.columnId, columns.id))
    .leftJoin(projects, eq(boards.projectId, projects.id))
    .where(eq(anchor, taskId))
    .orderBy(asc(tasks.title));

  return rows.map((row) => ({
    taskId: row.taskId,
    title: row.title,
    boardId: row.boardId,
    boardName: row.boardName,
    columnName: row.columnName,
    projectName: row.projectName,
    done: row.done,
  }));
}

/**
 * Would adding the edge `taskId → dependsOnTaskId` close a cycle? A cycle
 * exists iff `dependsOnTaskId` already (transitively) depends on `taskId`.
 * Breadth-first over the depends-on edges; the visited set keeps the walk
 * safe even if the graph already contains a cycle.
 */
async function wouldCreateCycle(
  database: AppDatabase,
  taskId: string,
  dependsOnTaskId: string,
): Promise<boolean> {
  let frontier = [dependsOnTaskId];
  const visited = new Set<string>();
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      if (id === taskId) return true;
      if (visited.has(id)) continue;
      visited.add(id);
      const rows = await database
        .select({ dependsOnTaskId: taskDependencies.dependsOnTaskId })
        .from(taskDependencies)
        .where(eq(taskDependencies.taskId, id));
      for (const row of rows) next.push(row.dependsOnTaskId);
    }
    frontier = next;
  }
  return false;
}

export async function createTaskDependency(
  taskId: string,
  dependsOnTaskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<TaskDependency> {
  // The dependent task must be writable; archived dependents are rejected here.
  await assertTaskWritable(database, taskId, ownerId);

  // The target must be readable by this user (owner-scoped lookup).
  const target = await requireTask(database, dependsOnTaskId, ownerId);

  // A target inside an archived project can never be completed, which would
  // leave the dependent permanently blocked.
  if (target.boardId) {
    const [targetBoard] = await database
      .select()
      .from(boards)
      .where(eq(boards.id, target.boardId))
      .limit(1);
    if (targetBoard?.projectId) {
      const project = await requireProject(database, targetBoard.projectId, ownerId);
      if (project.archived) {
        throw new ApiError("You can't depend on a task in an archived project.", 409);
      }
    }
  }

  if (taskId === dependsOnTaskId) {
    throw new ApiError("A task cannot depend on itself.", 409);
  }

  const existing = await database
    .select({ taskId: taskDependencies.taskId })
    .from(taskDependencies)
    .where(
      and(
        eq(taskDependencies.taskId, taskId),
        eq(taskDependencies.dependsOnTaskId, dependsOnTaskId),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    throw new ApiError("This task already depends on that task.", 409);
  }

  if (await wouldCreateCycle(database, taskId, dependsOnTaskId)) {
    throw new ApiError("That would create a circular dependency.", 409);
  }

  await database.insert(taskDependencies).values({ taskId, dependsOnTaskId });
  return { taskId, dependsOnTaskId };
}

export async function removeTaskDependency(
  taskId: string,
  dependsOnTaskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<{ ok: true }> {
  await assertTaskWritable(database, taskId, ownerId);
  await database
    .delete(taskDependencies)
    .where(
      and(
        eq(taskDependencies.taskId, taskId),
        eq(taskDependencies.dependsOnTaskId, dependsOnTaskId),
      ),
    );
  return { ok: true };
}

export async function listDependencyCandidates(
  taskId: string,
  query: string,
  ownerId: string,
  database: AppDatabase = getDb(),
  limit = CANDIDATE_LIMIT,
): Promise<TaskDependencyCandidate[]> {
  const normalized = query.trim();
  if (!normalized) return [];
  // The task must exist and be readable before we expose workspace contents.
  await requireTask(database, taskId, ownerId);

  const pattern = `%${normalized.replace(/[\\%_]/g, "\\$&")}%`;
  // Task identifiers match the global search: the stored code tolerates the
  // `MAS-` prefix, case and hyphen/space variations, and an exact raw task id
  // always resolves.
  const codeTerm = normalizeTaskCode(normalized);
  const codePattern = `%${codeTerm.replace(/[\\%_]/g, "\\$&")}%`;
  const existingTargets = database
    .select({ id: taskDependencies.dependsOnTaskId })
    .from(taskDependencies)
    .where(eq(taskDependencies.taskId, taskId));

  const rows = await database
    .select({
      taskId: tasks.id,
      title: tasks.title,
      boardId: boards.id,
      boardName: boards.name,
      columnName: columns.name,
      projectName: projects.name,
      done: columns.isDone,
    })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .innerJoin(columns, eq(tasks.columnId, columns.id))
    .leftJoin(projects, eq(boards.projectId, projects.id))
    .where(
      and(
        eq(boards.ownerId, ownerId),
        ne(tasks.id, taskId),
        // Archived-project tasks can never satisfy a dependency.
        sql`(${projects.id} is null or ${projects.archived} = 0)`,
        not(inArray(tasks.id, existingTargets)),
        or(
          sql`lower(${tasks.title}) like lower(${pattern}) escape '\\'`,
          sql`lower(coalesce(${tasks.description}, '')) like lower(${pattern}) escape '\\'`,
          codeTerm.length > 0 ? sql`${tasks.code} like ${codePattern} escape '\\'` : undefined,
          sql`lower(${tasks.id}) = lower(${normalized})`,
        ),
      ),
    )
    .orderBy(sql`case when ${tasks.dueDate} is null then 1 else 0 end`, tasks.dueDate)
    .limit(limit);

  const candidates: TaskDependencyCandidate[] = [];
  for (const row of rows) {
    if (await wouldCreateCycle(database, taskId, row.taskId)) continue;
    candidates.push({
      taskId: row.taskId,
      title: row.title,
      boardId: row.boardId,
      boardName: row.boardName,
      columnName: row.columnName,
      projectName: row.projectName,
      done: row.done,
    });
  }
  return candidates;
}
