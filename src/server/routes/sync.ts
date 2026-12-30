import { Hono } from "hono";

import { ApiError, handleRouteError, jsonOk, parseJsonBody } from "@/lib/api";
import { getLocalUser } from "@/lib/server/desktop";
import {
  ackSchema,
  applyCloudConflictSchema,
  applySchema,
  keepLocalConflictSchema,
  prepareSchema,
  recordConflictsSchema,
} from "@/sync/contract";
import { importLocalWorkspace } from "@/sync/import-local";
import { applyRemoteChanges } from "@/sync/apply";
import {
  applyCloudConflict,
  keepLocalConflict,
  listSyncConflicts,
  recordSyncConflicts,
} from "@/sync/conflicts";
import { acknowledgeChanges, getSyncState, prepareSync } from "@/sync/outbox";

/**
 * The Electron main process starts the local API with `MASAR_SYNC_SCOPE` set to
 * the remote user id only when the process is serving that account's sync
 * mirror database. The ordinary local-workspace server never sets it, so sync
 * mutations can never touch local workspace data even if a stray request
 * arrives during a workspace switch.
 */
function requireSyncScope(): string {
  const scope = process.env.MASAR_SYNC_SCOPE?.trim();
  if (!scope) {
    throw new ApiError("This workspace is not connected to premium sync.", 409);
  }
  return scope;
}

/**
 * Remote board upserts reference the implicit local account row, so the mirror
 * must have it before the first sync cycle applies anything — the renderer's
 * own requests normally create it, but the sync engine can run first.
 */
async function ensureSyncWorkspaceUser(): Promise<void> {
  await getLocalUser();
}

export const syncRoutes = new Hono();

syncRoutes.post("/sync/prepare", async (c) => {
  try {
    const input = await parseJsonBody(c.req.raw, prepareSchema);
    const scope = requireSyncScope();
    if (input.remoteUserId !== scope) {
      throw new ApiError("This workspace belongs to a different premium account.", 409);
    }
    await ensureSyncWorkspaceUser();
    return jsonOk({
      state: await prepareSync(input.remoteUserId, input.resetCursor),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/apply", async (c) => {
  try {
    requireSyncScope();
    await ensureSyncWorkspaceUser();
    const input = await parseJsonBody(c.req.raw, applySchema);
    return jsonOk(await applyRemoteChanges(input.nextRevision, input.changes));
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/ack", async (c) => {
  try {
    requireSyncScope();
    const input = await parseJsonBody(c.req.raw, ackSchema);
    return jsonOk({
      deleted: await acknowledgeChanges(input.throughId, input.accepted),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.get("/sync/conflicts", async (_c) => {
  try {
    requireSyncScope();
    return jsonOk({ conflicts: await listSyncConflicts() });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/conflicts/record", async (c) => {
  try {
    requireSyncScope();
    const input = await parseJsonBody(c.req.raw, recordConflictsSchema);
    return jsonOk({
      recorded: await recordSyncConflicts(input.conflicts),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/conflicts/:conflictId/apply-cloud", async (c) => {
  try {
    requireSyncScope();
    const input = await parseJsonBody(c.req.raw, applyCloudConflictSchema);
    await applyCloudConflict(c.req.param("conflictId"), input.current ?? undefined);
    return jsonOk({ state: await getSyncState() });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/conflicts/:conflictId/keep-local", async (c) => {
  try {
    requireSyncScope();
    const input = await parseJsonBody(c.req.raw, keepLocalConflictSchema);
    await keepLocalConflict(c.req.param("conflictId"), input.revision);
    return jsonOk({ state: await getSyncState() });
  } catch (error) {
    return handleRouteError(error);
  }
});

syncRoutes.post("/sync/import-local", async (_c) => {
  try {
    requireSyncScope();
    const localDatabaseUrl = process.env.MASAR_LOCAL_DB_URL?.trim();
    if (!localDatabaseUrl) {
      throw new ApiError("The local workspace is not available.", 409);
    }
    await ensureSyncWorkspaceUser();
    return jsonOk(await importLocalWorkspace(localDatabaseUrl), 201);
  } catch (error) {
    return handleRouteError(error);
  }
});
