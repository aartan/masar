import { randomUUID } from "node:crypto";

import { PremiumApiError, type PremiumApiClient } from "./client";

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
  /** Id of the server-side pre-restore snapshot retained for recovery. */
  snapshotId?: string | null;
}

const INVALID_CLOUD_RESPONSE_MESSAGE =
  "The sync server returned an invalid restore response; the cloud workspace may have been restored.";

/**
 * Raised when the cloud workspace was restored (or may have been restored) but
 * the local mirror could not be updated. `cloud` is null when the server's
 * response could not be read, so the request remains resumable through its
 * idempotency key.
 */
export class LocalRestoreAfterCloudError extends Error {
  constructor(
    readonly cloud: CloudRestoreResult | null,
    cause: unknown,
  ) {
    super(
      cloud
        ? "The cloud workspace was restored, but the local copy could not be updated."
        : INVALID_CLOUD_RESPONSE_MESSAGE,
    );
    this.name = "LocalRestoreAfterCloudError";
    this.cause = cause;
  }
}

export function validateCloudRestoreResult(raw: unknown): CloudRestoreResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.workspaceRevision !== "number" ||
    !Number.isFinite(record.workspaceRevision) ||
    record.workspaceRevision < 0 ||
    !Array.isArray(record.entities)
  ) {
    return null;
  }
  const entities: CloudRestoreResult["entities"] = [];
  for (const entry of record.entities) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const entity = entry as Record<string, unknown>;
    if (
      typeof entity.entityType !== "string" ||
      typeof entity.entityId !== "string" ||
      typeof entity.revision !== "number" ||
      !Number.isFinite(entity.revision)
    ) {
      return null;
    }
    entities.push({
      entityType: entity.entityType,
      entityId: entity.entityId,
      revision: Math.trunc(entity.revision),
    });
  }
  const result: CloudRestoreResult = {
    workspaceRevision: Math.trunc(record.workspaceRevision),
    entities,
  };
  if (typeof record.snapshotId === "string" && record.snapshotId.length > 0) {
    result.snapshotId = record.snapshotId;
  }
  return result;
}

export type RestoreJournalPhase = "cloud-pending" | "cloud-restored";
/** Whether the restore is the user's requested restore or a recovery undo. */
export type RestorePurpose = "restore" | "recovery";

export interface RestoreJournal {
  version: 1;
  /** Also used as the restore request's Idempotency-Key across retries. */
  id: string;
  userId: string;
  purpose: RestorePurpose;
  phase: RestoreJournalPhase;
  backup: unknown;
  cloud: CloudRestoreResult | null;
  createdAt: string;
  updatedAt: string;
}

export interface RestoreJournalStore {
  load(): Promise<RestoreJournal | null>;
  save(journal: RestoreJournal): Promise<void>;
  clear(): Promise<void>;
}

export interface OnlineRestoreOptions {
  userId?: string;
  idempotencyKey?: string;
  purpose?: RestorePurpose;
  journal?: RestoreJournalStore;
  now?: () => Date;
  /** Called once the cloud restore result is safely persisted. */
  onCloudRestored?: (cloud: CloudRestoreResult) => Promise<void> | void;
}

/**
 * Run an operation while sync is paused: the paused flag is raised before
 * waiting for any in-flight cycle to drain, and always lowered afterwards.
 */
export async function withSyncPause<T>(
  setPaused: (paused: boolean) => void,
  idle: () => Promise<void>,
  action: () => Promise<T>,
): Promise<T> {
  setPaused(true);
  try {
    await idle();
    return await action();
  } finally {
    setPaused(false);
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

function isDefinitiveRejection(error: unknown): boolean {
  if (!(error instanceof PremiumApiError)) return false;
  return [400, 401, 402, 403, 404, 413, 422].includes(error.status);
}

async function clearJournal(store: RestoreJournalStore | undefined): Promise<void> {
  if (!store) return;
  try {
    await store.clear();
  } catch {
    /* a stale journal is safe to retry; do not hide the original error */
  }
}

async function applyLocalAfterCloud(
  cloud: CloudRestoreResult,
  backup: unknown,
  api: LocalApi,
  store: RestoreJournalStore | undefined,
  options: OnlineRestoreOptions,
): Promise<CloudRestoreResult> {
  await options.onCloudRestored?.(cloud);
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
    // Keep the journal in `cloud-restored` so the next attempt (or the
    // "Restore previous workspace" action) knows the cloud already changed.
    throw new LocalRestoreAfterCloudError(cloud, error);
  }
  await clearJournal(store);
  return cloud;
}

/**
 * Online-sync mode: replace the cloud workspace, then replace the local
 * mirror and seed its revision table from the server-assigned revisions.
 * A subsequent sync cycle pulls nothing (the cursor already points at the
 * new workspace revision) and future edits push with correct causal bases.
 *
 * When a journal store is supplied, the phase and cloud result are persisted
 * before and after the cloud request so an interrupted restore can be resumed
 * without repeating side effects. Retrying with the same journal id reuses the
 * request's Idempotency-Key.
 */
export async function restoreCloudAndLocal(
  client: Pick<PremiumApiClient, "restoreWorkspace">,
  backup: unknown,
  api: LocalApi,
  options: OnlineRestoreOptions = {},
): Promise<CloudRestoreResult> {
  const now = options.now ?? (() => new Date());
  const store = options.journal;
  const timestamp = now().toISOString();
  const idempotencyKey = options.idempotencyKey ?? randomUUID();
  const journal: RestoreJournal | null = store
    ? {
        version: 1,
        id: idempotencyKey,
        userId: options.userId ?? "current",
        purpose: options.purpose ?? "restore",
        phase: "cloud-pending",
        backup,
        cloud: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      }
    : null;
  if (store && journal) await store.save(journal);

  let raw: unknown;
  try {
    raw = await client.restoreWorkspace(backup, idempotencyKey);
  } catch (error) {
    if (isDefinitiveRejection(error)) await clearJournal(store);
    throw error;
  }

  const cloud = validateCloudRestoreResult(raw);
  if (!cloud) {
    // Keep the journal in `cloud-pending`; retrying with the same idempotency
    // key lets the server return its original response without restoring twice.
    throw new LocalRestoreAfterCloudError(null, new Error(INVALID_CLOUD_RESPONSE_MESSAGE));
  }

  if (store && journal) {
    journal.phase = "cloud-restored";
    journal.cloud = cloud;
    journal.updatedAt = now().toISOString();
    try {
      await store.save(journal);
    } catch (error) {
      // The cloud restore committed but its result could not be recorded.
      // Retrying with the journal's idempotency key replays the stored result.
      throw new LocalRestoreAfterCloudError(cloud, error);
    }
  }

  return applyLocalAfterCloud(cloud, backup, api, store, options);
}

/**
 * Resume an interrupted online restore from the persisted journal. Returns
 * null when there is nothing to resume. A `cloud-restored` journal skips the
 * cloud call; a `cloud-pending` journal retries it with the original
 * idempotency key so an ambiguous crash cannot double-restore.
 */
export async function resumeOnlineRestore(
  client: Pick<PremiumApiClient, "restoreWorkspace">,
  api: LocalApi,
  options: OnlineRestoreOptions = {},
): Promise<CloudRestoreResult | null> {
  const store = options.journal;
  if (!store) return null;
  const journal = await store.load();
  if (!journal) return null;
  if (options.userId && journal.userId !== options.userId) {
    throw new Error("A previous restore belongs to a different account.");
  }
  const now = options.now ?? (() => new Date());

  if (journal.phase === "cloud-restored" && journal.cloud) {
    const cloud = validateCloudRestoreResult(journal.cloud);
    if (!cloud) {
      throw new LocalRestoreAfterCloudError(
        null,
        new Error("The stored cloud restore result is malformed."),
      );
    }
    return applyLocalAfterCloud(cloud, journal.backup, api, store, options);
  }

  let raw: unknown;
  try {
    raw = await client.restoreWorkspace(journal.backup, journal.id);
  } catch (error) {
    if (isDefinitiveRejection(error)) await clearJournal(store);
    throw error;
  }
  const cloud = validateCloudRestoreResult(raw);
  if (!cloud) {
    throw new LocalRestoreAfterCloudError(null, new Error(INVALID_CLOUD_RESPONSE_MESSAGE));
  }
  journal.phase = "cloud-restored";
  journal.cloud = cloud;
  journal.updatedAt = now().toISOString();
  try {
    await store.save(journal);
  } catch (error) {
    throw new LocalRestoreAfterCloudError(cloud, error);
  }
  return applyLocalAfterCloud(cloud, journal.backup, api, store, options);
}
