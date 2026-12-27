import { eq, like } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { tasks } from "@/db/schema";
import {
  BASE_TASK_CODE_LENGTH,
  canonicalTaskCodes,
  deriveTaskCode,
  planTaskCodeWrites,
  type TaskCodeDerive,
} from "./task-codes";

type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

/**
 * Resolves the code for a task about to be inserted, inside the caller's
 * create transaction (before the insert, so the unique index never sees a
 * duplicate). On a collision the whole colliding group is reconciled per the
 * canonical ascending-UUID rule — which may re-code an existing task when the
 * newcomer's UUID is smaller (rare; required so every device converges).
 * Existing tasks whose canonical code is unchanged are never touched.
 */
export async function assignTaskCodeForCreate(
  tx: Transaction,
  taskId: string,
  derive: TaskCodeDerive = deriveTaskCode,
): Promise<string> {
  const base = derive(taskId, BASE_TASK_CODE_LENGTH);
  const colliding = await tx
    .select({ id: tasks.id, code: tasks.code })
    .from(tasks)
    .where(like(tasks.code, `${base}%`));
  if (colliding.length === 0) return base;

  const assignments = canonicalTaskCodes([...colliding.map((row) => row.id), taskId], derive);
  const current = new Map(colliding.map((row) => [row.id, row.code]));
  const finalCodes = new Map(colliding.map((row) => [row.id, assignments.get(row.id)!]));
  for (const write of planTaskCodeWrites(current, finalCodes)) {
    await tx.update(tasks).set({ code: write.code }).where(eq(tasks.id, write.id));
  }
  return assignments.get(taskId)!;
}
