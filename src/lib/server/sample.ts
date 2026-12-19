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

/** Key of the marker row recording that the sample workspace was seeded. */
export const SAMPLE_MARKER_KEY = "sample-workspace-seeded";

/**
 * Whether the local API process may seed the sample workspace at startup.
 *
 * The sample is only ever created in the free local workspace:
 * - Premium sync mirrors run with `MASAR_SYNC_SCOPE` set, and their content
 *   belongs to the signed-in account, so the sample never enters sync.
 * - Tests and other embedding harnesses can opt out with
 *   `MASAR_NO_SAMPLE_SEED=1` so they keep a deterministic empty workspace.
 */
export function isSampleSeedingEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.MASAR_SYNC_SCOPE?.trim()) return false;
  if (env.MASAR_NO_SAMPLE_SEED?.trim()) return false;
  return true;
}

/** True when the workspace marker row already exists. */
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

/**
 * True when the workspace owns any projects, folders or boards. Seeding only
 * ever targets a truly fresh workspace, so existing installations (including
 * upgrades from versions without the sample) are never touched.
 */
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
 * Seed the sample project into a fresh local workspace.
 *
 * Idempotent and safe by construction: it refuses to run when the workspace
 * marker exists or the workspace already has any content, and the marker is
 * written in the same transaction as the rows, so the sample is created
 * exactly once per installation. The sample lives in its own project, which
 * the user can rename, archive or delete like any other.
 *
 * @returns true when the sample was created, false when it was skipped.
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
