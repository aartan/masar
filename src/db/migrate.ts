import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

import { resolveCommentRoots } from "@/lib/comment-threads";
import { availableTaskCode, deriveTaskCode, type TaskCodeDerive } from "@/lib/server/task-codes";

const LEGACY_BASE_REVISION_MIGRATION = "0014_sync_change_base_revision";
const BASE_REVISION_COLUMN = "base_revision";
const LEGACY_BASE_REVISION_COLUMN = "base_revision_legacy";

interface Journal {
  entries?: Array<{ tag?: string; when?: number }>;
}

function migrationTimestamp(migrationsFolder: string, tag: string): number | null {
  try {
    const journal = JSON.parse(
      readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
    ) as Journal;
    const entry = journal.entries?.find((candidate) => candidate.tag === tag);
    return typeof entry?.when === "number" ? entry.when : null;
  } catch {
    return null;
  }
}

async function lastAppliedMigration(client: Client): Promise<number> {
  try {
    const result = await client.execute(
      "select created_at from __drizzle_migrations order by created_at desc limit 1",
    );
    return Number(result.rows[0]?.created_at ?? 0);
  } catch {
    return 0;
  }
}

async function syncChangesColumns(client: Client): Promise<Set<string>> {
  try {
    const result = await client.execute("pragma table_info(sync_changes)");
    return new Set(result.rows.map((row) => String(row.name)));
  } catch {
    return new Set();
  }
}

/**
 * Some early desktop databases applied the original `0004_daily_shen`
 * migration, which added `sync_changes.base_revision`. That migration was
 * later replaced by `0004_third_zodiak`, and current `0014` adds
 * `base_revision` again. SQLite has no `ADD COLUMN IF NOT EXISTS`, so rename
 * the legacy column before Drizzle runs.
 *
 * SQLite rewrites trigger references on `RENAME COLUMN`, so the old triggers
 * keep working and write to the legacy column. The new
 * `sync_changes_capture_base` trigger fills the current column from
 * `sync_entity_revisions`, which is what the sync engine reads.
 */
async function adoptLegacyBaseRevision(client: Client, migrationsFolder: string): Promise<void> {
  const migrationAt = migrationTimestamp(migrationsFolder, LEGACY_BASE_REVISION_MIGRATION);
  if (migrationAt === null) return;
  if ((await lastAppliedMigration(client)) >= migrationAt) return;

  const columns = await syncChangesColumns(client);
  if (!columns.has(BASE_REVISION_COLUMN)) return;
  if (columns.has(LEGACY_BASE_REVISION_COLUMN)) return;

  // A partially applied 0014 may have left the central trigger behind. Drop it
  // so 0014 recreates it against the current column name.
  await client.execute("drop trigger if exists `sync_changes_capture_base`");
  await client.execute(
    "ALTER TABLE `sync_changes` RENAME COLUMN `base_revision` TO `base_revision_legacy`",
  );
}

/**
 * Assigns public task identifiers (spec: `spec/SPEC-task-identifiers.md`) to
 * tasks created before the `code` column existed. Deterministic (ascending
 * task id, shortest free derivation from the same hash), idempotent (only
 * rows with `code IS NULL`) and resumable (one atomic write batch; an
 * interrupted run rolls back and the next startup fills what remains).
 * Existing non-null codes are treated as taken and never rewritten.
 */
async function backfillTaskCodes(client: Client, derive: TaskCodeDerive): Promise<void> {
  const result = await client.execute("select id, code from tasks");
  const taken = new Set<string>();
  const pending: string[] = [];
  for (const row of result.rows) {
    const code = row.code === null || row.code === undefined ? null : String(row.code);
    if (code === null) {
      pending.push(String(row.id));
    } else {
      taken.add(code);
    }
  }
  if (pending.length === 0) return;

  pending.sort();
  const statements = pending.map((id) => {
    const code = availableTaskCode(id, taken, derive);
    taken.add(code);
    return { sql: "update tasks set code = ? where id = ? and code is null", args: [code, id] };
  });
  await client.batch(statements, "write");
}

/**
 * One-level message threads: flatten legacy arbitrary-depth comment chains in
 * place. Preserves every comment and its metadata; orphans re-root at their
 * highest existing comment and cycles break deterministically at the earliest
 * comment. Runs atomically with sync-trigger suppression so migrating does not
 * enqueue outbox rows, and normalizes already-queued comment snapshots in
 * place so offline replies carry the canonical root parent.
 */
async function backfillCommentThreads(client: Client): Promise<void> {
  const tx = await client.transaction("write");
  try {
    const commentRows = await tx.execute("select id, parent_id, created_at from comments");
    const nodes = commentRows.rows.map((row) => ({
      id: String(row.id),
      parentId:
        row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
      createdAt: Number(row.created_at ?? 0),
    }));
    const rootById = resolveCommentRoots(nodes);
    const updates: Array<{ id: string; nextParentId: string | null }> = [];
    for (const node of nodes) {
      if (!node.parentId) continue;
      const rootId = rootById.get(node.id) ?? node.id;
      const nextParentId = rootId === node.id ? null : rootId;
      if (nextParentId !== node.parentId) updates.push({ id: node.id, nextParentId });
    }

    const outboxRows = await tx.execute(
      "select id, data from sync_changes where entity_type = 'comment' and deleted = 0",
    );
    const outboxUpdates: Array<{ id: number; data: string }> = [];
    for (const row of outboxRows.rows) {
      if (typeof row.data !== "string") continue;
      let data: Record<string, unknown>;
      try {
        const parsed = JSON.parse(row.data) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        data = parsed as Record<string, unknown>;
      } catch {
        continue;
      }
      const parentId = data.parent_id;
      if (typeof parentId !== "string" || parentId.length === 0) continue;
      const commentId = typeof data.id === "string" ? data.id : null;
      const rootId =
        (commentId ? rootById.get(commentId) : undefined) ?? rootById.get(parentId) ?? parentId;
      const nextParentId = commentId && rootId === commentId ? null : rootId;
      if (nextParentId === parentId) continue;
      outboxUpdates.push({
        id: Number(row.id),
        data: JSON.stringify({ ...data, parent_id: nextParentId }),
      });
    }

    if (updates.length === 0 && outboxUpdates.length === 0) {
      await tx.commit();
      return;
    }

    // Suppress comment outbox triggers while rewriting parent_id. If the
    // workspace has no sync_state row yet, create a temporary suppress row and
    // remove it afterwards; otherwise restore the exact previous flag.
    let suppressionRowAdded = false;
    let previousApplying: number | null = null;
    if (updates.length > 0) {
      const state = await tx.execute("select applying from sync_state where id = 1");
      if (state.rows.length > 0) {
        previousApplying = Number(state.rows[0]?.applying ?? 0);
        await tx.execute("update sync_state set applying = 1 where id = 1");
      } else {
        suppressionRowAdded = true;
        await tx.execute(
          "insert into sync_state (id, device_id, applying) values (1, 'migration', 1)",
        );
      }
    }

    for (const update of updates) {
      await tx.execute({
        sql: "update comments set parent_id = ? where id = ?",
        args: [update.nextParentId, update.id],
      });
    }
    for (const update of outboxUpdates) {
      await tx.execute({
        sql: "update sync_changes set data = ? where id = ?",
        args: [update.data, update.id],
      });
    }

    if (updates.length > 0) {
      if (suppressionRowAdded) {
        await tx.execute("delete from sync_state where id = 1 and device_id = 'migration'");
      } else {
        await tx.execute({
          sql: "update sync_state set applying = ? where id = 1",
          args: [previousApplying ?? 0],
        });
      }
    }

    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

export interface MigrateDatabaseOptions {
  /** Injectable derivation for tests that need forced task-code collisions. */
  deriveTaskCode?: TaskCodeDerive;
}

export async function migrateDatabase(
  client: Client,
  migrationsFolder: string,
  options: MigrateDatabaseOptions = {},
): Promise<void> {
  await adoptLegacyBaseRevision(client, migrationsFolder);
  await migrate(drizzle(client), { migrationsFolder });
  await backfillTaskCodes(client, options.deriveTaskCode ?? deriveTaskCode);
  await backfillCommentThreads(client);
}
