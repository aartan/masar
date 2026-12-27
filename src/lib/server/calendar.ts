import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { boards, columns, labels } from "@/db/schema";
import type { CalendarData } from "@/lib/types";
import { fetchBoardSummaries, fetchTasks, serializeColumn, serializeLabel } from "./queries";

export async function getCalendarData(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<CalendarData> {
  const ownedBoardIds = database
    .select({ id: boards.id })
    .from(boards)
    .where(eq(boards.ownerId, ownerId));

  const [boardRows, columnRows, labelRows, taskRows] = await Promise.all([
    fetchBoardSummaries(database, ownerId),
    database
      .select()
      .from(columns)
      .where(inArray(columns.boardId, ownedBoardIds))
      .orderBy(asc(columns.boardId), asc(columns.position)),
    database
      .select()
      .from(labels)
      .where(
        and(
          eq(labels.ownerId, ownerId),
          or(inArray(labels.boardId, ownedBoardIds), isNull(labels.boardId)),
        ),
      )
      .orderBy(asc(labels.createdAt)),
    fetchTasks(database, { ownerId }),
  ]);

  return {
    boards: boardRows,
    columns: columnRows.map(serializeColumn),
    labels: labelRows.map(serializeLabel),
    tasks: taskRows,
  };
}
