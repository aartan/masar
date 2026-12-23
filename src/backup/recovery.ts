import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";

import type { Client } from "@libsql/client";
import { z } from "zod";

import { resolveDatabaseConfig } from "@/db/config";
import { getClient } from "@/db";
import { exportWorkspaceFrom } from "./export";
import {
  BackupValidationError,
  backupSchema,
  canonicalWorkspaceJson,
  parseBackup,
  summarizeBackup,
  type BackupFile,
  type BackupSummary,
} from "./format";
import {
  readSyncData,
  restoreWorkspaceAtomic,
  RestoreVerificationError,
  verifyRestoredStateRead,
  type RecoverySyncData,
  type RestoreRevisions,
  type SyncRestoreExpectation,
} from "./restore";

/**
 * Automatic pre-restore recovery snapshots.
 *
 * A snapshot is a self-contained JSON document with the full workspace export
 * plus the local-only sync bookkeeping tables (`sync_changes`,
 * `sync_entity_revisions`, `sync_conflicts`, `sync_state`), so reverting a
 * restore recovers pending pushes and the sync cursor too.
 *
 * Snapshots are written to a unique pending file before the restore changes
 * anything. Only after the restore is verified does the pending file become
 * the single latest snapshot, atomically replacing the previous one. A failed
 * or interrupted restore therefore never overwrites or deletes the existing
 * recovery snapshot.
 */

const RECOVERY_KIND = "masar-recovery";
const RECOVERY_VERSION = 1;

const syncStateSchema = z.object({
  id: z.number().int(),
  device_id: z.string(),
  remote_user_id: z.string().nullable(),
  last_revision: z.number().int().nonnegative(),
  last_synced_at: z.number().int().nonnegative().nullable(),
  bootstrapped: z.number().int(),
  applying: z.number().int(),
});

const syncChangeSchema = z.object({
  id: z.number().int(),
  entity_type: z.string().min(1),
  entity_id: z.string().min(1),
  deleted: z.number().int(),
  data: z.string(),
  updated_at: z.number().int(),
  base_revision: z.number().int().nullable(),
  created_at: z.number().int(),
});

const syncRevisionSchema = z.object({
  entity_type: z.string().min(1),
  entity_id: z.string().min(1),
  revision: z.number().int().nonnegative(),
});

const syncConflictSchema = z.object({
  id: z.string().min(1),
  entity_type: z.string().min(1),
  entity_id: z.string().min(1),
  local_data: z.string(),
  local_deleted: z.number().int(),
  local_updated_at: z.number().int(),
  cloud_data: z.string(),
  cloud_deleted: z.number().int(),
  cloud_updated_at: z.number().int(),
  winning_revision: z.number().int(),
  project_id: z.string().nullable(),
  project_name: z.string().nullable(),
  board_id: z.string().nullable(),
  board_name: z.string().nullable(),
  entity_label: z.string().nullable(),
  created_at: z.number().int(),
});

const recoverySnapshotSchema = z.object({
  kind: z.literal(RECOVERY_KIND),
  version: z.literal(RECOVERY_VERSION),
  id: z.string().min(1),
  scope: z.string().min(1),
  createdAt: z.string().datetime({ offset: true }),
  reason: z.string().min(1),
  targetFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  backup: backupSchema,
  sync: z.object({
    state: syncStateSchema.nullable(),
    changes: z.array(syncChangeSchema),
    entityRevisions: z.array(syncRevisionSchema),
    conflicts: z.array(syncConflictSchema),
  }),
});

export interface RecoverySnapshot {
  kind: typeof RECOVERY_KIND;
  version: typeof RECOVERY_VERSION;
  id: string;
  scope: string;
  createdAt: string;
  reason: string;
  targetFingerprint: string;
  backup: BackupFile;
  sync: RecoverySyncData;
}

export interface RecoverySnapshotInfo {
  available: boolean;
  scope: string;
  source: "latest" | "pending" | null;
  snapshot: {
    id: string;
    createdAt: string;
    reason: string;
    scope: string;
    summary: BackupSummary;
  } | null;
  error?: string;
}

export interface RecoverySource {
  snapshot: RecoverySnapshot;
  backup: BackupFile;
  filePath: string;
  source: "latest" | "pending";
}

export class RecoverySnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoverySnapshotError";
  }
}

export class RecoveryUnavailableError extends Error {
  constructor(message = "No recovery snapshot is available.") {
    super(message);
    this.name = "RecoveryUnavailableError";
  }
}

export class RecoveryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoveryConflictError";
  }
}

export interface RestoreRecoveryHooks {
  verifyPostCommit?: (
    client: Client,
    backup: BackupFile,
    expectation: SyncRestoreExpectation,
  ) => Promise<void>;
  /** Test seam invoked inside the restore transaction after writing rows. */
  beforeCommit?: () => Promise<void>;
}

export function recoveryScope(): string {
  return process.env.MASAR_SYNC_SCOPE?.trim() || "local";
}

/**
 * Recovery snapshots live in `MASAR_BACKUP_DIR` when configured (the desktop
 * passes its userData/recovery directory and tests pass a temp directory), and
 * otherwise in a `recovery` directory beside the SQLite database file.
 */
export function recoveryDirectory(env: Record<string, string | undefined> = process.env): string {
  const configured = env.MASAR_BACKUP_DIR?.trim();
  if (configured) return path.resolve(configured);

  const url = resolveDatabaseConfig(env).url;
  if (url.startsWith("file:")) {
    let filePath = url.slice("file:".length);
    if (filePath.startsWith("//")) filePath = filePath.slice(2);
    const query = filePath.indexOf("?");
    if (query >= 0) filePath = filePath.slice(0, query);
    if (filePath && filePath !== ":memory:") {
      return path.join(path.dirname(path.resolve(filePath)), "recovery");
    }
  }
  return path.resolve("recovery");
}

function safeScope(scope: string): string {
  const compact = scope.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "workspace";
  const digest = createHash("sha256").update(scope).digest("hex").slice(0, 8);
  return `${compact}-${digest}`;
}

function latestSnapshotPath(scope = recoveryScope()): string {
  return path.join(recoveryDirectory(), `latest-${safeScope(scope)}.json`);
}

function pendingPrefix(scope = recoveryScope()): string {
  return `pending-${safeScope(scope)}-`;
}

function pendingSnapshotPath(id: string, scope = recoveryScope()): string {
  return path.join(recoveryDirectory(), `${pendingPrefix(scope)}${id}.json`);
}

function workspaceFingerprint(backup: BackupFile): string {
  return createHash("sha256").update(canonicalWorkspaceJson(backup.workspace)).digest("hex");
}

// Exported for tests and the local restore route.
export function backupFingerprint(backup: BackupFile): string {
  return workspaceFingerprint(backup);
}

async function writeTextAtomic(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function listPendingPaths(scope = recoveryScope()): Promise<string[]> {
  const directory = recoveryDirectory();
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const prefix = pendingPrefix(scope);
  return entries
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .map((name) => path.join(directory, name));
}

async function parseSnapshotText(text: string): Promise<RecoverySnapshot> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RecoverySnapshotError("The recovery snapshot is not valid JSON.");
  }
  const parsed = recoverySnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RecoverySnapshotError(
      `The recovery snapshot is malformed (${issue?.path.join(".") || "snapshot"}): ${
        issue?.message ?? "check the file"
      }`,
    );
  }
  let backup: BackupFile;
  try {
    backup = parseBackup(parsed.data.backup);
  } catch (error) {
    throw new RecoverySnapshotError(
      error instanceof Error
        ? `The recovery snapshot backup is invalid: ${error.message}`
        : "The recovery snapshot backup is invalid.",
    );
  }
  return {
    ...parsed.data,
    backup,
    sync: parsed.data.sync as RecoverySyncData,
  };
}

async function readSnapshotFile(filePath: string): Promise<RecoverySnapshot | null> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const snapshot = await parseSnapshotText(text);
  const scope = recoveryScope();
  if (snapshot.scope !== scope) {
    throw new RecoverySnapshotError(
      "The recovery snapshot belongs to a different workspace or account.",
    );
  }
  return snapshot;
}

export async function createRecoverySnapshot(
  client: Client,
  targetBackup: BackupFile,
  reason: string,
): Promise<RecoverySnapshot> {
  const tx = await client.transaction("read");
  try {
    const backup = await exportWorkspaceFrom(tx, new Date(), {
      name: "masar",
      version: process.env.MASAR_APP_VERSION?.trim() || "unknown",
    });
    const sync = await readSyncData(tx);
    await tx.commit();
    return {
      kind: RECOVERY_KIND,
      version: RECOVERY_VERSION,
      id: randomUUID(),
      scope: recoveryScope(),
      createdAt: new Date().toISOString(),
      reason,
      targetFingerprint: workspaceFingerprint(targetBackup),
      backup,
      sync,
    };
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      /* the read transaction may already be closed */
    }
    throw error;
  } finally {
    tx.close();
  }
}

export async function stageRecoverySnapshot(
  client: Client,
  targetBackup: BackupFile,
  reason: string,
): Promise<{ snapshot: RecoverySnapshot; filePath: string }> {
  const snapshot = await createRecoverySnapshot(client, targetBackup, reason);
  const filePath = pendingSnapshotPath(snapshot.id, snapshot.scope);
  await writeTextAtomic(filePath, JSON.stringify(snapshot));
  return { snapshot, filePath };
}

async function cleanupPendingSnapshots(scope = recoveryScope()): Promise<void> {
  for (const pendingPath of await listPendingPaths(scope)) {
    await unlink(pendingPath).catch(() => undefined);
  }
}

export async function promoteRecoverySnapshot(
  stagedPath: string,
  scope = recoveryScope(),
): Promise<void> {
  await mkdir(path.dirname(latestSnapshotPath(scope)), { recursive: true });
  await rename(stagedPath, latestSnapshotPath(scope));
  await cleanupPendingSnapshots(scope);
}

/**
 * If a previous restore committed its data but the process died before
 * promoting the staged snapshot, the current workspace matches the pending
 * snapshot's target fingerprint. Promote that snapshot now so the pre-restore
 * state becomes the recovery point and clean up stale pending files.
 */
export async function reconcilePendingSnapshots(client: Client): Promise<boolean> {
  const scope = recoveryScope();
  const pendingPaths = await listPendingPaths(scope);
  if (pendingPaths.length === 0) return false;

  const current = await readCurrentWorkspace(client);
  const currentFingerprint = workspaceFingerprint(current);
  const committed: RecoverySnapshot[] = [];
  for (const filePath of pendingPaths) {
    try {
      const snapshot = await readSnapshotFile(filePath);
      if (snapshot && snapshot.targetFingerprint === currentFingerprint) {
        committed.push(snapshot);
      }
    } catch {
      /* corrupt pending files are left in place and never promoted */
    }
  }
  if (committed.length === 0) return false;

  committed.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const chosen = committed[0]!;
  const chosenPath = pendingSnapshotPath(chosen.id, scope);
  await mkdir(recoveryDirectory(), { recursive: true });
  await rename(chosenPath, latestSnapshotPath(scope));
  await cleanupPendingSnapshots(scope);
  return true;
}

async function readCurrentWorkspace(client: Client): Promise<BackupFile> {
  const tx = await client.transaction("read");
  try {
    const backup = await exportWorkspaceFrom(tx, new Date(), {
      name: "masar",
      version: process.env.MASAR_APP_VERSION?.trim() || "unknown",
    });
    await tx.commit();
    return backup;
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      /* already closed */
    }
    throw error;
  } finally {
    tx.close();
  }
}

async function readRecoverySource(): Promise<RecoverySource | null> {
  const scope = recoveryScope();
  const latestPath = latestSnapshotPath(scope);
  const latest = await readSnapshotFile(latestPath);
  if (latest) {
    return { snapshot: latest, backup: latest.backup, filePath: latestPath, source: "latest" };
  }

  const pendingPaths = await listPendingPaths(scope);
  let lastError: unknown = null;
  const candidates: Array<{ source: RecoverySource; createdAt: string }> = [];
  for (const filePath of pendingPaths) {
    try {
      const snapshot = await readSnapshotFile(filePath);
      if (snapshot) {
        candidates.push({
          source: { snapshot, backup: snapshot.backup, filePath, source: "pending" },
          createdAt: snapshot.createdAt,
        });
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (candidates.length > 0) {
    candidates.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return candidates[0]!.source;
  }
  if (lastError) {
    throw lastError instanceof Error
      ? lastError
      : new RecoverySnapshotError("The recovery snapshot could not be read.");
  }
  return null;
}

export async function getRecoveryInfo(): Promise<RecoverySnapshotInfo> {
  const scope = recoveryScope();
  try {
    const source = await readRecoverySource();
    if (!source) {
      return { available: false, scope, source: null, snapshot: null };
    }
    return {
      available: true,
      scope,
      source: source.source,
      snapshot: {
        id: source.snapshot.id,
        createdAt: source.snapshot.createdAt,
        reason: source.snapshot.reason,
        scope: source.snapshot.scope,
        summary: summarizeBackup(source.backup),
      },
    };
  } catch (error) {
    return {
      available: false,
      scope,
      source: null,
      snapshot: null,
      error: error instanceof Error ? error.message : "The recovery snapshot could not be read.",
    };
  }
}

async function rollbackFromRecoverySnapshot(snapshot: RecoverySnapshot): Promise<void> {
  const client = getClient();
  await restoreWorkspaceAtomic(snapshot.backup, { sync: snapshot.sync, verify: true });
  await verifyRestoredStateRead(client, snapshot.backup, {
    kind: "snapshot",
    sync: snapshot.sync,
  });
}

/**
 * Restore a validated backup with a staged recovery snapshot, pre- and
 * post-commit verification, and automatic rollback from the snapshot if
 * post-commit verification fails. The recovery snapshot replaces the previous
 * latest snapshot only after everything succeeds.
 */
export async function restoreWorkspaceWithRecovery(
  backup: BackupFile,
  options: { revisions?: RestoreRevisions | null; hooks?: RestoreRecoveryHooks } = {},
): Promise<{ summary: BackupSummary; snapshot: RecoverySnapshot }> {
  const client = getClient();
  await reconcilePendingSnapshots(client);

  const staged = await stageRecoverySnapshot(client, backup, "before-restore");
  const expectation: SyncRestoreExpectation = options.revisions
    ? { kind: "online-revisions", revisions: options.revisions }
    : { kind: "offline" };

  // A failed transaction rolls back completely, so the previous workspace is
  // intact; the staged pending snapshot stays on disk and the previous latest
  // snapshot is untouched.
  await restoreWorkspaceAtomic(backup, {
    revisions: options.revisions ?? null,
    verify: true,
    hooks: options.hooks?.beforeCommit ? { beforeCommit: options.hooks.beforeCommit } : undefined,
  });

  try {
    if (options.hooks?.verifyPostCommit) {
      await options.hooks.verifyPostCommit(client, backup, expectation);
    } else {
      await verifyRestoredStateRead(client, backup, expectation);
    }
  } catch (error) {
    try {
      await rollbackFromRecoverySnapshot(staged.snapshot);
    } catch (rollbackError) {
      throw new RestoreVerificationError(
        `The restored workspace failed verification and could not be rolled back automatically. ` +
          `The pre-restore recovery snapshot was retained. ` +
          `(${error instanceof Error ? error.message : String(error)}; rollback: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          })`,
      );
    }
    throw new RestoreVerificationError(
      `The restored workspace failed verification and was rolled back${
        error instanceof Error ? `: ${error.message}` : "."
      }`,
    );
  }

  await promoteRecoverySnapshot(staged.filePath, staged.snapshot.scope);
  return { summary: summarizeBackup(backup), snapshot: staged.snapshot };
}

/**
 * Restore the most recent pre-restore recovery snapshot (local workspace and
 * sync bookkeeping). The current state is itself staged as the next recovery
 * snapshot first, and the old snapshot is only replaced after the recovery
 * verifies.
 */
export async function restorePreviousWorkspace(
  hooks?: RestoreRecoveryHooks,
): Promise<{ summary: BackupSummary; snapshot: RecoverySnapshot; source: RecoverySnapshot }> {
  const client = getClient();
  await reconcilePendingSnapshots(client);

  const source = await readRecoverySource();
  if (!source) throw new RecoveryUnavailableError();

  const staged = await stageRecoverySnapshot(client, source.backup, "before-recovery");
  const expectation: SyncRestoreExpectation = {
    kind: "snapshot",
    sync: source.snapshot.sync,
  };

  await restoreWorkspaceAtomic(source.backup, {
    sync: source.snapshot.sync,
    verify: true,
    hooks: hooks?.beforeCommit ? { beforeCommit: hooks.beforeCommit } : undefined,
  });

  try {
    if (hooks?.verifyPostCommit) {
      await hooks.verifyPostCommit(client, source.backup, expectation);
    } else {
      await verifyRestoredStateRead(client, source.backup, expectation);
    }
  } catch (error) {
    try {
      await rollbackFromRecoverySnapshot(staged.snapshot);
    } catch (rollbackError) {
      throw new RestoreVerificationError(
        `Recovering the previous workspace failed verification and could not be rolled back. ` +
          `The recovery snapshot was retained. ` +
          `(${error instanceof Error ? error.message : String(error)}; rollback: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          })`,
      );
    }
    throw new RestoreVerificationError(
      `Recovering the previous workspace failed verification and was rolled back${
        error instanceof Error ? `: ${error.message}` : "."
      }`,
    );
  }

  await promoteRecoverySnapshot(staged.filePath, staged.snapshot.scope);
  return {
    summary: summarizeBackup(source.backup),
    snapshot: staged.snapshot,
    source: source.snapshot,
  };
}

/** Test helper: remove all recovery files for the active scope. */
export async function clearRecoveryFiles(): Promise<void> {
  const scope = recoveryScope();
  await rm(latestSnapshotPath(scope), { force: true });
  await cleanupPendingSnapshots(scope);
}

/** Re-exported for callers that validate snapshots directly. */
export { BackupValidationError };
