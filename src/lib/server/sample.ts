import { count, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import {
  boards,
  columns,
  comments,
  folders,
  labels,
  notes,
  projects,
  subtasks,
  taskLabels,
  tasks,
  whiteboards,
  workspaceMeta,
} from "@/db/schema";
import { buildSampleWorkspace } from "./sample-data";

export const SAMPLE_MARKER_KEY = "sample-workspace-seeded";

/**
 * Premium sync mirrors (`MASAR_SYNC_SCOPE`) never get the sample, so it never
 * enters sync. `MASAR_NO_SAMPLE_SEED=1` opts tests out.
 */
export function isSampleSeedingEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.MASAR_SYNC_SCOPE?.trim()) return false;
  if (env.MASAR_NO_SAMPLE_SEED?.trim()) return false;
  return true;
}

export async function isSampleSeeded(
  database: AppDatabase = getDb(),
): Promise<boolean> {
  const [row] = await database
    .select({ key: workspaceMeta.key })
    .from(workspaceMeta)
    .where(eq(workspaceMeta.key, SAMPLE_MARKER_KEY))
    .limit(1);
  return Boolean(row);
}

export async function workspaceHasContent(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<boolean> {
  const [[projectRow], [boardRow], [folderRow]] = await Promise.all([
    database
      .select({ value: count() })
      .from(projects)
      .where(eq(projects.ownerId, ownerId)),
    database
      .select({ value: count() })
      .from(boards)
      .where(eq(boards.ownerId, ownerId)),
    database
      .select({ value: count() })
      .from(folders)
      .where(eq(folders.ownerId, ownerId)),
  ]);
  return (
    (projectRow?.value ?? 0) + (boardRow?.value ?? 0) + (folderRow?.value ?? 0) >
    0
  );
}

/**
 * Runs only on a workspace with no marker and no content, and writes the
 * marker in the same transaction as the rows, so the sample is created at
 * most once per installation.
 */
export async function ensureSampleWorkspace(
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<boolean> {
  if (await isSampleSeeded(database)) return false;
  if (await workspaceHasContent(ownerId, database)) return false;

  const sample = buildSampleWorkspace(ownerId);
  await database.transaction(async (tx) => {
    await tx.insert(projects).values(sample.projectRows);
    await tx.insert(folders).values(sample.folderRows);
    await tx.insert(boards).values(sample.boardRows);
    await tx.insert(columns).values(sample.columnRows);
    await tx.insert(labels).values(sample.labelRows);
    await tx.insert(tasks).values(sample.taskRows);
    if (sample.taskLabelRows.length > 0) {
      await tx.insert(taskLabels).values(sample.taskLabelRows);
    }
    if (sample.subtaskRows.length > 0) {
      await tx.insert(subtasks).values(sample.subtaskRows);
    }
    if (sample.commentRows.length > 0) {
      await tx.insert(comments).values(sample.commentRows);
    }
    await tx.insert(whiteboards).values(sample.whiteboardRows);
    await tx.insert(notes).values(sample.noteRows);
    await tx.insert(workspaceMeta).values({
      key: SAMPLE_MARKER_KEY,
      value: new Date().toISOString(),
      createdAt: new Date(),
    });
  });

  return true;
}
