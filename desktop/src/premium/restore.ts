import type { PremiumApiClient } from "./client";

/**
 * Orchestration for the two restore modes. The Electron main process owns the
 * premium session and the sync engine, so the renderer never touches files or
 * tokens directly: it inspects a backup, shows the summary, then asks main to
 * restore. This module is the testable core of that flow.
 */

export interface LocalApi {
  request<T = unknown>(
    path: string,
    init?: { method?: string; body?: unknown; timeoutMs?: number },
  ): Promise<T>;
}

export interface CloudRestoreResult {
  workspaceRevision: number;
  entities: Array<{ entityType: string; entityId: string; revision: number }>;
}

/** Raised when the cloud restore succeeded but the local mirror did not. */
export class LocalRestoreAfterCloudError extends Error {
  constructor(
    readonly cloud: CloudRestoreResult,
    cause: unknown,
  ) {
    super("The cloud workspace was restored, but the local copy could not be updated.");
    this.name = "LocalRestoreAfterCloudError";
    this.cause = cause;
  }
}

/**
 * Offline mode: replace the local workspace only. The cloud workspace is never
 * contacted and cloud data is not affected.
 */
export async function restoreLocalWorkspaceOnly(backup: unknown, api: LocalApi): Promise<void> {
  await api.request("/api/backup/restore", {
    method: "POST",
    body: { backup },
    timeoutMs: 180_000,
  });
}

/**
 * Online-sync mode: replace the cloud workspace, then replace the local
 * mirror and seed its revision table from the server-assigned revisions.
 * A subsequent sync cycle pulls nothing (the cursor already points at the
 * new workspace revision) and future edits push with correct causal bases.
 */
export async function restoreCloudAndLocal(
  client: Pick<PremiumApiClient, "restoreWorkspace">,
  backup: unknown,
  api: LocalApi,
): Promise<CloudRestoreResult> {
  const cloud = await client.restoreWorkspace(backup);
  if (
    !cloud ||
    typeof cloud.workspaceRevision !== "number" ||
    !Number.isFinite(cloud.workspaceRevision) ||
    !Array.isArray(cloud.entities)
  ) {
    throw new Error("The sync server returned an invalid restore response.");
  }
  try {
    await api.request("/api/backup/restore", {
      method: "POST",
      body: {
        backup,
        revisions: { workspaceRevision: cloud.workspaceRevision, entities: cloud.entities },
      },
      timeoutMs: 180_000,
    });
  } catch (error) {
    throw new LocalRestoreAfterCloudError(cloud, error);
  }
  return cloud;
}
