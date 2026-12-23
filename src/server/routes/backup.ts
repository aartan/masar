import { Hono } from "hono";
import { z } from "zod";

import { exportWorkspace } from "@/backup/export";
import {
  assertBackupIntegrity,
  BackupValidationError,
  backupSchema,
  maxBackupBytes,
  type BackupFile,
} from "@/backup/format";
import { restoreWorkspace, type RestoreEntityRevision } from "@/backup/restore";
import { getClient } from "@/db";
import { ApiError, handleRouteError, jsonOk } from "@/lib/api";

const ENTITY_TYPES = [
  "project",
  "folder",
  "board",
  "column",
  "task",
  "label",
  "task_label",
  "subtask",
  "comment",
  "whiteboard",
  "note",
  "task_image",
] as const;

const restoreEntityRevisionSchema = z.object({
  entityType: z.enum(ENTITY_TYPES),
  entityId: z.string().min(1).max(120),
  revision: z.number().int().nonnegative(),
});

const restoreRevisionsSchema = z.object({
  workspaceRevision: z.number().int().nonnegative(),
  entities: z.array(restoreEntityRevisionSchema).max(200_000),
});

const restoreRequestSchema = z.object({
  backup: backupSchema,
  revisions: restoreRevisionsSchema.nullable().optional(),
});

/**
 * The server process serves exactly one database: the offline local workspace,
 * or (with `MASAR_SYNC_SCOPE` set) one premium account's sync mirror. Backup
 * routes therefore can only ever touch the active workspace. An online restore
 * additionally requires the revisions the Premium Sync API assigned to the
 * restored entities, so the local mirror can never diverge from the cloud.
 */
function requireRestoreRevisions(revisions: z.infer<typeof restoreRevisionsSchema> | null): void {
  const scope = process.env.MASAR_SYNC_SCOPE?.trim();
  if (!scope) return;
  if (!revisions) {
    throw new ApiError(
      "This workspace is connected to premium sync. Restore the cloud workspace first.",
      409,
    );
  }
}

async function readBackupRequest(request: Request): Promise<{
  backup: BackupFile;
  revisions: { workspaceRevision: number; entities: RestoreEntityRevision[] } | null;
}> {
  const raw = await request.text();
  const limit = maxBackupBytes();
  if (Buffer.byteLength(raw, "utf8") > limit) {
    throw new ApiError(
      `The backup file is too large (${Math.round(limit / 1024 / 1024)} MiB limit).`,
      413,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError("The request body must be valid JSON.", 400);
  }
  const input = restoreRequestSchema.parse(parsed);
  // Cross-table checks (duplicates, dangling references) fail here with a
  // precise message instead of a foreign-key error mid-transaction.
  assertBackupIntegrity(input.backup);
  requireRestoreRevisions(input.revisions ?? null);
  return { backup: input.backup, revisions: input.revisions ?? null };
}

export const backupRoutes = new Hono();

backupRoutes.get("/backup/export", async (_c) => {
  try {
    return jsonOk(
      await exportWorkspace(getClient(), new Date(), {
        name: "masar",
        version: process.env.MASAR_APP_VERSION?.trim() || "unknown",
      }),
    );
  } catch (error) {
    return handleRouteError(error);
  }
});

backupRoutes.post("/backup/restore", async (c) => {
  try {
    const { backup, revisions } = await readBackupRequest(c.req.raw);
    const summary = await restoreWorkspace(backup, { revisions });
    return jsonOk({ summary, mode: revisions ? "online" : "offline" });
  } catch (error) {
    if (error instanceof BackupValidationError) {
      return handleRouteError(new ApiError(error.message, 422));
    }
    return handleRouteError(error);
  }
});
