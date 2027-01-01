import { randomUUID } from "node:crypto";

import { getClient } from "@/db";
import {
  assertSyncEntityType,
  type AcceptedSyncChange,
  type LocalSyncChange,
  type SyncEntityType,
  type SyncStateView,
} from "@/sync/contract";

import { bootstrapChanges } from "./bootstrap";

/**
 * Outbox and cursor bookkeeping: prepare, pending listing, state view and
 * ack. The cursor/outbox updates that must stay atomic with applied remote
 * batches live in the apply module — file organisation never splits a
 * transaction (ADR-0003).
 */

export async function prepareSync(
  remoteUserId: string,
  resetCursor = false,
): Promise<SyncStateView> {
  const client = getClient();
  const tx = await client.transaction("write");
  try {
    const existing = await tx.execute({
      sql: "select device_id, remote_user_id, bootstrapped from sync_state where id = 1",
      args: [],
    });
    const row = existing.rows[0];
    const deviceId = typeof row?.device_id === "string" ? row.device_id : randomUUID();
    const previousRemoteUser = typeof row?.remote_user_id === "string" ? row.remote_user_id : null;

    // A mirror file belongs to exactly one premium account. Re-bootstrapping
    // for another account would queue the previous account's data into the
    // new workspace, so refuse instead.
    if (previousRemoteUser !== null && previousRemoteUser !== remoteUserId) {
      throw new Error(
        `This workspace is bound to premium account ${previousRemoteUser}. Sign out before connecting ${remoteUserId}.`,
      );
    }

    await tx.execute({
      sql: `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
            values (1, ?, ?, 0, null, 0, 0)
            on conflict(id) do update set
              device_id = excluded.device_id,
              remote_user_id = excluded.remote_user_id`,
      args: [deviceId, remoteUserId],
    });

    if (resetCursor) {
      // The server revision can move backwards after a restore. Keep the
      // outbox so unsynced local work is still pushed; only restart the pull
      // cursor.
      await tx.execute(
        "update sync_state set last_revision = 0, last_synced_at = null where id = 1",
      );
    }

    const bootstrapped = await tx.execute("select bootstrapped from sync_state where id = 1");
    if (Number(bootstrapped.rows[0]?.bootstrapped ?? 0) === 0) {
      await tx.execute("delete from sync_changes");
      await bootstrapChanges(tx);
      await tx.execute("update sync_state set bootstrapped = 1 where id = 1");
    } else {
      // While offline/disconnected the outbox can contain several updates for
      // the same entity. Only the newest state is needed because sync is
      // entity-based, not an operation journal.
      await tx.execute(
        `delete from sync_changes
         where id not in (
           select max(id) from sync_changes group by entity_type, entity_id
         )`,
      );

      // Upgrade reconciliation: an install that synced before per-entity
      // revision tracking existed has already pulled data (last_revision > 0)
      // but no revision rows. Replay the pull from zero once so every entity's
      // server revision is recorded; the outbox is preserved so the conflict
      // inbox can surface anything that diverged before the backfill completes.
      if (!resetCursor) {
        const revisionCount = await tx.execute(
          "select count(*) as count from sync_entity_revisions",
        );
        const state = await tx.execute("select last_revision from sync_state where id = 1");
        const hasRevisions = Number(revisionCount.rows[0]?.count ?? 0) > 0;
        const lastRevision = Number(state.rows[0]?.last_revision ?? 0);
        if (!hasRevisions && lastRevision > 0) {
          await tx.execute(
            "update sync_state set last_revision = 0, last_synced_at = null where id = 1",
          );
        }
      }
    }

    await tx.commit();
    return getSyncState();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

export async function getSyncState(): Promise<SyncStateView> {
  const client = getClient();
  const state = await client.execute(
    "select device_id, remote_user_id, last_revision, last_synced_at, bootstrapped from sync_state where id = 1",
  );
  const [pending, conflicts] = await Promise.all([
    client.execute("select count(*) as count from sync_changes"),
    client.execute("select count(*) as count from sync_conflicts"),
  ]);
  const row = state.rows[0];
  return {
    deviceId: typeof row?.device_id === "string" ? row.device_id : "",
    remoteUserId: typeof row?.remote_user_id === "string" ? row.remote_user_id : null,
    lastRevision: Number(row?.last_revision ?? 0),
    lastSyncedAt:
      typeof row?.last_synced_at === "number" ? new Date(row.last_synced_at).toISOString() : null,
    bootstrapped: Number(row?.bootstrapped ?? 0) === 1,
    pendingChanges: Number(pending.rows[0]?.count ?? 0),
    conflictCount: Number(conflicts.rows[0]?.count ?? 0),
  };
}

/**
 * SQLite has no boolean storage type, so JSON captured by triggers serializes
 * flags as integer 0/1. Normalize comment flags to the boolean wire contract
 * when reading the outbox so existing pending rows also sync cleanly.
 */
function normalizePendingData(
  entityType: SyncEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (entityType !== "comment") return data;
  let normalized = data;
  for (const field of ["deleted", "edited"] as const) {
    const value = normalized[field];
    if (typeof value === "number") {
      normalized = { ...normalized, [field]: value === 1 };
    }
  }
  return normalized;
}

export async function listPendingChanges(
  afterId: number,
  limit: number,
): Promise<LocalSyncChange[]> {
  const client = getClient();
  const result = await client.execute({
    sql: `select id, entity_type, entity_id, deleted, data, updated_at, base_revision
          from sync_changes
          where id > ? order by id asc limit ?`,
    args: [afterId, limit],
  });
  return result.rows.map((row) => {
    const entityType = assertSyncEntityType(String(row.entity_type));
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(row.data ?? "{}"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = normalizePendingData(entityType, parsed as Record<string, unknown>);
      }
    } catch {
      /* Defensive: corrupt outbox rows are surfaced as empty data. */
    }
    return {
      id: Number(row.id),
      entityType,
      entityId: String(row.entity_id),
      deleted: Number(row.deleted) === 1,
      data,
      updatedAt: new Date(Number(row.updated_at)).toISOString(),
      baseRevision:
        row.base_revision === null || row.base_revision === undefined
          ? null
          : Number(row.base_revision),
    };
  });
}

/**
 * Recording revisions at ack time, not at the next pull, means edits queued
 * in between already carry the correct base revision.
 */
export async function acknowledgeChanges(
  throughId: number,
  accepted: AcceptedSyncChange[] = [],
): Promise<number> {
  if (!Number.isInteger(throughId) || throughId < 0) {
    throw new Error("throughId must be a non-negative integer");
  }
  const client = getClient();
  const tx = await client.transaction("write");
  try {
    for (const change of accepted) {
      const entityType = assertSyncEntityType(change.entityType);
      const revision = Math.trunc(change.revision);
      if (!Number.isInteger(revision) || revision < 0) {
        throw new Error("accepted revisions must be non-negative integers");
      }
      // Revisions only move forward: a replayed or duplicate ack must never
      // regress an entity below a revision the pull already recorded.
      await tx.execute({
        sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
              values (?, ?, ?)
              on conflict(entity_type, entity_id) do update set
                revision = max(revision, excluded.revision)`,
        args: [entityType, change.entityId, revision],
      });
    }
    const result = await tx.execute({
      sql: "delete from sync_changes where id <= ?",
      args: [throughId],
    });
    await tx.commit();
    return Number(result.rowsAffected ?? 0);
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}
