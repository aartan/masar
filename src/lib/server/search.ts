import { and, eq, or, sql } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, columns, tasks } from "@/db/schema";
import type { Priority } from "@/lib/constants";
import { formatTaskCode, normalizeTaskCode } from "@/lib/server/task-codes";
import type { SearchResult } from "@/lib/types";

export async function searchTasks(
  ownerId: string,
  query: string,
  limit = 20,
  database: AppDatabase = getDb(),
): Promise<SearchResult[]> {
  const normalized = query.trim();
  if (!normalized) return [];
  const escape = (value: string) => value.replace(/[\\%_]/g, "\\$&");
  const pattern = `%${escape(normalized)}%`;
  const codeTerm = normalizeTaskCode(normalized);
  const codePattern = `%${escape(codeTerm)}%`;

  const rows = await database
    .select({
      taskId: tasks.id,
      code: tasks.code,
      title: tasks.title,
      boardId: boards.id,
      boardName: boards.name,
      columnName: columns.name,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
    })
    .from(tasks)
    .innerJoin(boards, eq(tasks.boardId, boards.id))
    .innerJoin(columns, eq(tasks.columnId, columns.id))
    .where(
      and(
        eq(boards.ownerId, ownerId),
        or(
          sql`lower(${tasks.title}) like lower(${pattern}) escape '\\'`,
          sql`lower(coalesce(${tasks.description}, '')) like lower(${pattern}) escape '\\'`,
          codeTerm.length > 0 ? sql`${tasks.code} like ${codePattern} escape '\\'` : undefined,
        ),
      ),
    )
    .orderBy(sql`case when ${tasks.dueDate} is null then 1 else 0 end`, tasks.dueDate)
    .limit(limit);

  return rows.map((row) => ({
    taskId: row.taskId,
    code: row.code ? formatTaskCode(row.code) : null,
    title: row.title,
    boardId: row.boardId,
    boardName: row.boardName,
    columnName: row.columnName,
    priority: row.priority as Priority,
    dueDate: row.dueDate,
  }));
}
