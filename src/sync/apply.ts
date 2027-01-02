import type { Transaction } from "@libsql/client";

import { exportRemovedProject } from "@/backup/removed-project-export";
import { getClient } from "@/db";
import { resolveCommentThreadRoot } from "@/lib/comment-threads";
import {
  canonicalTaskCodes,
  deriveTaskCode,
  isTaskCode,
  planTaskCodeWrites,
} from "@/lib/server/task-codes";
import { type ApplyResult, type RemoteSyncChange, type SyncEntityType } from "@/sync/contract";
import {
  asBoolean,
  asNullableString,
  asNumber,
  asString,
  longerTaskCode,
  nowMs,
  toMs,
} from "@/sync/helpers";

/**
 * Pull application: dependency-ordered upserts and deletions, local-wins
 * reconciliation, revocation exports and revision bookkeeping — everything
 * that turns a remote batch into local rows inside one transaction. The row
 * primitives below are exported for the conflicts module, which applies
 * conflict resolutions through the same paths.
 */

async function handleProjectRemoval(tx: Transaction, change: RemoteSyncChange): Promise<boolean> {
  const membership = await tx.execute({
    sql: "select 1 from project_memberships where project_id = ? limit 1",
    args: [change.entityId],
  });
  const wasMember = membership.rows.length > 0;
  const foreignReplica =
    typeof change.sourceWorkspaceId === "string" && change.sourceWorkspaceId.length > 0;
  if (!wasMember && !foreignReplica) return false;

  const nameRows = await tx.execute({
    sql: "select name from projects where id = ?",
    args: [change.entityId],
  });
  const name =
    typeof nameRows.rows[0]?.name === "string" ? nameRows.rows[0].name : "Shared project";

  const exported = await exportRemovedProject(tx, change.entityId, name);
  await tx.execute({
    sql: `insert into workspace_meta (key, value, created_at)
          values (?, ?, unixepoch() * 1000)
          on conflict(key) do update set value = excluded.value`,
    args: [
      `removed_project_export:${change.entityId}`,
      JSON.stringify({ ...exported, exportedAt: new Date().toISOString() }),
    ],
  });
  await tx.execute({
    sql: "delete from project_memberships where project_id = ?",
    args: [change.entityId],
  });
  await tx.execute({
    sql: "delete from project_user_profiles where project_id = ?",
    args: [change.entityId],
  });
  await tx.execute({
    sql: "delete from project_invites where project_id = ?",
    args: [change.entityId],
  });
  return true;
}

export async function applyRemoteChanges(
  nextRevision: number,
  changes: RemoteSyncChange[],
): Promise<ApplyResult> {
  if (!Number.isInteger(nextRevision) || nextRevision < 0) {
    throw new Error("nextRevision must be a non-negative integer");
  }
  const client = getClient();
  const tx = await client.transaction("write");
  const skipped: ApplyResult["skipped"] = [];
  let applied = 0;

  try {
    await tx.execute("update sync_state set applying = 1 where id = 1");

    // Revoked shared projects: preserve pending work in a local export while
    // the rows are still intact, before the tombstone batch deletes anything.
    const revokedProjectIds: string[] = [];
    for (const change of changes) {
      if (change.entityType === "project" && change.deleted) {
        if (await handleProjectRemoval(tx, change)) {
          revokedProjectIds.push(change.entityId);
        }
      }
    }

    const deletions = changes
      .filter((change) => change.deleted)
      .sort((a, b) => dependencyRank(b.entityType) - dependencyRank(a.entityType));
    const folderDepths = folderUpsertDepths(changes);
    const upserts = changes
      .filter((change) => !change.deleted)
      .sort((a, b) => {
        const rank = dependencyRank(a.entityType) - dependencyRank(b.entityType);
        if (rank !== 0) return rank;
        if (a.entityType === "folder" && b.entityType === "folder") {
          return (folderDepths.get(a.entityId) ?? 0) - (folderDepths.get(b.entityId) ?? 0);
        }
        return 0;
      });

    for (const change of deletions) {
      // A revocation tombstone whose export was already handled must always
      // apply: the export preserved the pending work, and skipping the
      // tombstone would leave a permanent non-syncing zombie project behind.
      const revocationHandled =
        change.entityType === "project" && revokedProjectIds.includes(change.entityId);
      if (!revocationHandled) {
        if (await hasUnresolvedConflict(tx, change.entityType, change.entityId)) {
          skipped.push({
            entityType: change.entityType,
            entityId: change.entityId,
            reason: "Conflict awaiting resolution",
          });
          continue;
        }
        if (await keepLocalIfNewer(tx, change)) {
          // The local row wins for now. Do not advance this entity's revision:
          // the queued edit must keep the base it was actually created against.
          // The push then either proves same-device continuity or becomes a real
          // conflict instead of silently overwriting another device.
          skipped.push({
            entityType: change.entityType,
            entityId: change.entityId,
            reason: "Local change is newer",
          });
          continue;
        }
      }
      await deleteEntity(tx, change);
      await deleteEntityRevision(tx, change);
      applied += 1;
    }

    for (const change of upserts) {
      if (await hasUnresolvedConflict(tx, change.entityType, change.entityId)) {
        skipped.push({
          entityType: change.entityType,
          entityId: change.entityId,
          reason: "Conflict awaiting resolution",
        });
        continue;
      }
      if (await keepLocalIfNewer(tx, change)) {
        skipped.push({
          entityType: change.entityType,
          entityId: change.entityId,
          reason: "Local change is newer",
        });
        continue;
      }
      const reason = await applyUpsert(tx, change);
      if (reason) {
        skipped.push({ entityType: change.entityType, entityId: change.entityId, reason });
      } else {
        await storeEntityRevision(tx, change);
        applied += 1;
      }
    }

    await tx.execute({
      sql: "update sync_state set applying = 0, last_revision = ?, last_synced_at = ? where id = 1",
      args: [nextRevision, nowMs()],
    });
    await tx.commit();
    return { applied, skipped, lastRevision: nextRevision, revokedProjectIds };
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

async function storeEntityRevision(tx: Transaction, change: RemoteSyncChange): Promise<void> {
  if (typeof change.revision !== "number" || !Number.isFinite(change.revision)) {
    return;
  }
  await tx.execute({
    sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
          values (?, ?, ?)
          on conflict(entity_type, entity_id) do update set revision = excluded.revision`,
    args: [change.entityType, change.entityId, Math.trunc(change.revision)],
  });
}

/** The entity no longer exists on the server, so a recreation is a creation. */
async function deleteEntityRevision(tx: Transaction, change: RemoteSyncChange): Promise<void> {
  await tx.execute({
    sql: "delete from sync_entity_revisions where entity_type = ? and entity_id = ?",
    args: [change.entityType, change.entityId],
  });
}

async function hasUnresolvedConflict(
  tx: Transaction,
  entityType: SyncEntityType,
  entityId: string,
): Promise<boolean> {
  const result = await tx.execute({
    sql: "select 1 as found from sync_conflicts where entity_type = ? and entity_id = ? limit 1",
    args: [entityType, entityId],
  });
  return result.rows.length > 0;
}

/**
 * Depth of each folder upsert in the incoming batch. Folders sort parent-first
 * so a child never arrives before the self-referencing FK target. A parent that
 * is not part of the batch is assumed to already exist, so it contributes no
 * extra depth. Cyclic data is treated as a root rather than recursing forever.
 */
function folderUpsertDepths(changes: RemoteSyncChange[]): Map<string, number> {
  const parents = new Map<string, string | null>();
  for (const change of changes) {
    if (change.entityType !== "folder" || change.deleted) continue;
    const parentId = change.data.parent_id;
    parents.set(change.entityId, typeof parentId === "string" ? parentId : null);
  }

  const depths = new Map<string, number>();
  const visit = (id: string, trail: Set<string>): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    if (trail.has(id)) return 0;
    trail.add(id);
    const parentId = parents.get(id);
    const depth = parentId && parents.has(parentId) ? 1 + visit(parentId, trail) : 0;
    depths.set(id, depth);
    return depth;
  };
  for (const id of parents.keys()) visit(id, new Set());
  return depths;
}

function dependencyRank(type: SyncEntityType): number {
  switch (type) {
    case "project":
      return 0;
    case "folder":
      return 1;
    case "board":
      return 2;
    case "column":
      return 3;
    case "label":
      return 4;
    case "task":
      return 5;
    case "task_image":
      return 6;
    case "task_dependency":
      return 7;
    case "task_label":
      return 8;
    case "subtask":
      return 9;
    case "whiteboard":
      return 10;
    case "note":
      return 11;
    // Comments target task, whiteboard or note rows: they must rank after
    // every parent type so a same-page comment never applies before the
    // space it belongs to.
    case "comment":
      return 12;
    default:
      return 99;
  }
}

/**
 * Whether a junction row (task_label / task_dependency) exists for the given
 * composite entity id (`task_id:other_id`). Junction tables have no
 * `updated_at`, so existence is checked on the composite primary key.
 * Shared with the conflicts module, which snapshots live rows the same way.
 */
export async function junctionRowExists(
  tx: Transaction,
  entityType: SyncEntityType,
  entityId: string,
): Promise<boolean> {
  if (entityType === "task_label") {
    const separator = entityId.indexOf(":");
    if (separator < 0) return false;
    const taskId = entityId.slice(0, separator);
    const labelId = entityId.slice(separator + 1);
    if (!taskId || !labelId) return false;
    const result = await tx.execute({
      sql: "select 1 as found from task_labels where task_id = ? and label_id = ? limit 1",
      args: [taskId, labelId],
    });
    return result.rows.length > 0;
  }
  if (entityType === "task_dependency") {
    const separator = entityId.indexOf(":");
    if (separator < 0) return false;
    const taskId = entityId.slice(0, separator);
    const dependsOnTaskId = entityId.slice(separator + 1);
    if (!taskId || !dependsOnTaskId) return false;
    const result = await tx.execute({
      sql: "select 1 as found from task_dependencies where task_id = ? and depends_on_task_id = ? limit 1",
      args: [taskId, dependsOnTaskId],
    });
    return result.rows.length > 0;
  }
  return false;
}

/** Latest local timestamp for an entity, or null when unknown (junctions).
 *  Shared with the conflicts module. */
export async function localTimestamp(
  tx: Transaction,
  entityType: SyncEntityType,
  entityId: string,
): Promise<number | null> {
  const queries: Record<Exclude<SyncEntityType, "task_label" | "task_dependency">, string> = {
    project: "select updated_at as value from projects where id = ?",
    folder: "select updated_at as value from folders where id = ?",
    board: "select updated_at as value from boards where id = ?",
    column: "select updated_at as value from columns where id = ?",
    task: "select updated_at as value from tasks where id = ?",
    label: "select coalesce(updated_at, created_at) as value from labels where id = ?",
    subtask: "select coalesce(updated_at, created_at) as value from subtasks where id = ?",
    comment: "select coalesce(updated_at, created_at) as value from comments where id = ?",
    whiteboard: "select updated_at as value from whiteboards where board_id = ?",
    note: "select updated_at as value from notes where board_id = ?",
    task_image: "select updated_at as value from task_images where id = ?",
  };
  if (entityType === "task_label" || entityType === "task_dependency") return null;
  const result = await tx.execute({ sql: queries[entityType], args: [entityId] });
  const value = result.rows[0]?.value;
  return typeof value === "number" ? value : null;
}

/**
 * A remote pull must not overwrite an unsynced local edit. Keep the local row,
 * leave its immutable base revision untouched, and report it so the next push
 * can either prove same-device continuity or surface a real conflict.
 */
async function keepLocalIfNewer(tx: Transaction, change: RemoteSyncChange): Promise<boolean> {
  // Any pending outbox row is an unsynced local edit, regardless of whether the
  // entity has round-tripped the cloud yet. Clock comparison is not involved.
  const pending = await tx.execute({
    sql: "select 1 as found from sync_changes where entity_type = ? and entity_id = ? limit 1",
    args: [change.entityType, change.entityId],
  });
  if (pending.rows.length > 0) return true;

  const remote = Date.parse(change.updatedAt);
  if (!Number.isFinite(remote)) return false;

  // A local deletion is not present in the entity table, so check the outbox
  // tombstone before an older remote update can resurrect the row.
  const tombstone = await tx.execute({
    sql: `select max(updated_at) as value from sync_changes
          where entity_type = ? and entity_id = ? and deleted = 1`,
    args: [change.entityType, change.entityId],
  });
  const deletedAt = tombstone.rows[0]?.value;
  if (typeof deletedAt === "number" && deletedAt > remote) {
    return true;
  }

  const local = await localTimestamp(tx, change.entityType, change.entityId);
  if (local === null) return false;
  // Timestamps are the fallback only (a pending outbox row is checked first).
  // Device and server clocks are not synchronised, so treat near-equal values
  // as not-newer: a slightly ahead local clock must not manufacture phantom
  // conflicts from an older remote row that is actually newer.
  const CLOCK_SKEW_TOLERANCE_MS = 30_000;
  if (local <= remote + CLOCK_SKEW_TOLERANCE_MS) return false;
  if (change.entityType === "task_label" || change.entityType === "task_dependency") return false;

  await queueCurrentEntity(tx, change.entityType, change.entityId);
  return true;
}

/** Snapshot an entity's current row into the outbox. Shared with the
 *  conflicts module. */
export async function queueCurrentEntity(
  tx: Transaction,
  entityType: Exclude<SyncEntityType, "task_label" | "task_dependency">,
  entityId: string,
): Promise<void> {
  const statements: Record<Exclude<SyncEntityType, "task_label" | "task_dependency">, string> = {
    project: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'project', id, 0,
        json_object('id', id, 'owner_id', owner_id, 'name', name, 'description', description,
                    'position', position, 'archived', archived, 'archived_at', archived_at,
                    'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from projects where id = ?`,
    folder: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'folder', id, 0,
        json_object('id', id, 'owner_id', owner_id, 'project_id', project_id,
                    'parent_id', parent_id, 'name', name, 'position', position,
                    'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from folders where id = ?`,
    board: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'board', id, 0,
        json_object('id', id, 'owner_id', owner_id, 'project_id', project_id,
                    'folder_id', folder_id, 'type', type,
                    'name', name, 'description', description,
                    'remember_viewport', remember_viewport,
                    'position', position, 'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from boards where id = ?`,
    column: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'column', id, 0,
        json_object('id', id, 'board_id', board_id, 'name', name, 'position', position,
                    'is_done', is_done, 'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from columns where id = ?`,
    label: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'label', id, 0,
        json_object('id', id, 'board_id', board_id, 'name', name, 'color', color,
                    'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
        coalesce(updated_at, created_at, unixepoch() * 1000)
      from labels where id = ?`,
    task: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'task', id, 0,
        json_object('id', id, 'code', code, 'board_id', board_id, 'column_id', column_id, 'title', title,
                    'description', description, 'priority', priority, 'complexity', complexity,
                    'due_date', due_date, 'assignee', assignee, 'assignee_id', assignee_id,
                    'owner_id', owner_id, 'position', position,
                    'completed_at', completed_at, 'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from tasks where id = ?`,
    subtask: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'subtask', id, 0,
        json_object('id', id, 'task_id', task_id, 'title', title, 'completed', completed,
                    'position', position, 'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
        coalesce(updated_at, created_at, unixepoch() * 1000)
      from subtasks where id = ?`,
    comment: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'comment', id, 0,
        json_object('id', id, 'task_id', task_id, 'whiteboard_id', whiteboard_id, 'note_id', note_id,
                    'author', author, 'author_id', author_id, 'parent_id', parent_id,
                    'body', body, 'deleted', deleted, 'edited', edited,
                    'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
        coalesce(updated_at, created_at, unixepoch() * 1000)
      from comments where id = ?`,
    whiteboard: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'whiteboard', board_id, 0,
        json_object('id', board_id, 'board_id', board_id, 'scene', scene, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from whiteboards where board_id = ?`,
    note: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'note', board_id, 0,
        json_object('id', board_id, 'board_id', board_id, 'document', document,
                    'format', format, 'markdown', markdown, 'updated_at', updated_at),
        coalesce(updated_at, unixepoch() * 1000)
      from notes where board_id = ?`,
    task_image: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
      select 'task_image', id, 0,
        json_object('id', id, 'task_id', task_id, 'url', url, 'name', name,
                    'position', position, 'created_at', created_at, 'updated_at', updated_at),
        coalesce(updated_at, created_at, unixepoch() * 1000)
      from task_images where id = ?`,
  };
  await tx.execute({ sql: statements[entityType], args: [entityId] });
}

async function exists(tx: Transaction, table: string, id: string, column = "id"): Promise<boolean> {
  // Table and column names are internal constants, never user input.
  const result = await tx.execute({
    sql: `select 1 as found from ${table} where ${column} = ? limit 1`,
    args: [id],
  });
  return result.rows.length > 0;
}

/**
 * Return a project for a board that arrived without one. A fresh mirror can
 * pull legacy cloud boards before any project entity exists; those boards must
 * still appear in the sidebar. The deterministic id makes every device
 * converge on the same default project.
 */
async function defaultProjectForTx(tx: Transaction): Promise<string> {
  const existing = await tx.execute(
    `select id from projects
     where owner_id = 'local-user' and archived = 0
     order by position, created_at limit 1`,
  );
  const activeId = existing.rows[0]?.id;
  if (typeof activeId === "string") return activeId;

  const deterministicId = "default-project-local-user";
  if (await exists(tx, "projects", deterministicId)) return deterministicId;

  const now = nowMs();
  const positionResult = await tx.execute(
    "select coalesce(max(position), -1) + 1 as position from projects",
  );
  const position = Number(positionResult.rows[0]?.position ?? 0);
  await tx.execute({
    sql: `insert into projects
          (id, owner_id, name, description, position, archived, archived_at, created_at, updated_at)
          values (?, 'local-user', 'General', null, ?, 0, null, ?, ?)`,
    args: [deterministicId, position, now, now],
  });
  // Remote apply suppresses table triggers. Queue the new project explicitly
  // so it exists in the cloud workspace as well.
  await tx.execute({
    sql: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
          select 'project', id, 0,
            json_object('id', id, 'owner_id', owner_id, 'name', name, 'description', description,
                        'position', position, 'archived', archived, 'archived_at', archived_at,
                        'created_at', created_at, 'updated_at', updated_at),
            updated_at
          from projects where id = ?`,
    args: [deterministicId],
  });
  return deterministicId;
}

/** Delete an entity's row (with per-type fan-out rules). Shared with the
 *  conflicts module. */
export async function deleteEntity(tx: Transaction, change: RemoteSyncChange): Promise<void> {
  switch (change.entityType) {
    case "project": {
      await tx.execute({ sql: "delete from projects where id = ?", args: [change.entityId] });
      const orphaned = await tx.execute(
        "select 1 as found from boards where owner_id = 'local-user' and project_id is null limit 1",
      );
      if (orphaned.rows.length > 0) {
        const projectId = await defaultProjectForTx(tx);
        await tx.execute({
          sql: "update boards set project_id = ? where owner_id = 'local-user' and project_id is null",
          args: [projectId],
        });
      }
      break;
    }
    case "folder": {
      // Folder deletion fans out tombstones for every descendant. A bare
      // tombstone can still arrive first in a partial or conflicting batch, so
      // promote any survivors to the parent; their own tombstones then remove
      // the rows that were deleted with the folder.
      const result = await tx.execute({
        sql: "select parent_id from folders where id = ? limit 1",
        args: [change.entityId],
      });
      const parentId =
        typeof result.rows[0]?.parent_id === "string" ? result.rows[0].parent_id : null;
      await tx.execute({
        sql: "update boards set folder_id = ? where folder_id = ?",
        args: [parentId, change.entityId],
      });
      await tx.execute({
        sql: "update folders set parent_id = ? where parent_id = ?",
        args: [parentId, change.entityId],
      });
      await tx.execute({
        sql: "delete from folders where id = ?",
        args: [change.entityId],
      });
      break;
    }
    case "board":
      await tx.execute({ sql: "delete from boards where id = ?", args: [change.entityId] });
      break;
    case "column":
      await tx.execute({ sql: "delete from columns where id = ?", args: [change.entityId] });
      break;
    case "task":
      await tx.execute({ sql: "delete from tasks where id = ?", args: [change.entityId] });
      break;
    case "label":
      await tx.execute({ sql: "delete from labels where id = ?", args: [change.entityId] });
      break;
    case "task_label": {
      const [fallbackTask, fallbackLabel] = change.entityId.split(":", 2);
      const taskId = asString(change.data.task_id, fallbackTask ?? "");
      const labelId = asString(change.data.label_id, fallbackLabel ?? "");
      await tx.execute({
        sql: "delete from task_labels where task_id = ? and label_id = ?",
        args: [taskId, labelId],
      });
      break;
    }
    case "task_dependency": {
      const [fallbackTask, fallbackDependsOn] = change.entityId.split(":", 2);
      const taskId = asString(change.data.task_id, fallbackTask ?? "");
      const dependsOnTaskId = asString(change.data.depends_on_task_id, fallbackDependsOn ?? "");
      await tx.execute({
        sql: "delete from task_dependencies where task_id = ? and depends_on_task_id = ?",
        args: [taskId, dependsOnTaskId],
      });
      break;
    }
    case "subtask":
      await tx.execute({ sql: "delete from subtasks where id = ?", args: [change.entityId] });
      break;
    case "comment":
      await tx.execute({ sql: "delete from comments where id = ?", args: [change.entityId] });
      break;
    case "whiteboard":
      await tx.execute({
        sql: "delete from whiteboards where board_id = ?",
        args: [change.entityId],
      });
      break;
    case "note":
      await tx.execute({
        sql: "delete from notes where board_id = ?",
        args: [change.entityId],
      });
      break;
    case "task_image":
      await tx.execute({
        sql: "delete from task_images where id = ?",
        args: [change.entityId],
      });
      break;
  }
}

/** Insert or update one remote entity row. Returns a skip reason, or null on
 *  success. Shared with the conflicts module. */
export async function applyUpsert(
  tx: Transaction,
  change: RemoteSyncChange,
): Promise<string | null> {
  const data = change.data;
  const now = nowMs();

  switch (change.entityType) {
    case "project": {
      await tx.execute({
        sql: `insert into projects (id, owner_id, name, description, position, archived, archived_at, created_at, updated_at)
              values (?, 'local-user', ?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                owner_id = 'local-user', name = excluded.name, description = excluded.description,
                position = excluded.position,
                archived = excluded.archived, archived_at = excluded.archived_at,
                updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          asString(data.name, "Untitled project"),
          asNullableString(data.description),
          asNumber(data.position),
          asBoolean(data.archived) ? 1 : 0,
          data.archived_at === null || data.archived_at === undefined
            ? null
            : toMs(data.archived_at, now),
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
    case "folder": {
      // A folder can arrive before its project or parent in an unusual pull.
      // Keep it visible by falling back to the default project/root rather
      // than dropping the row.
      const projectId = asNullableString(data.project_id);
      const resolvedProjectId =
        projectId && (await exists(tx, "projects", projectId))
          ? projectId
          : await defaultProjectForTx(tx);
      let parentId = asNullableString(data.parent_id);
      if (parentId) {
        const parent = await tx.execute({
          sql: "select project_id from folders where id = ? limit 1",
          args: [parentId],
        });
        if (parent.rows[0]?.project_id !== resolvedProjectId) parentId = null;
      }
      await tx.execute({
        sql: `insert into folders (id, owner_id, project_id, parent_id, name, position, created_at, updated_at)
              values (?, 'local-user', ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                owner_id = 'local-user', project_id = excluded.project_id,
                parent_id = excluded.parent_id, name = excluded.name,
                position = excluded.position, updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          resolvedProjectId,
          parentId,
          asString(data.name, "Untitled folder"),
          asNumber(data.position),
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
    case "board": {
      // Legacy cloud rows have no project, and an out-of-order parent can be
      // missing. Assign the board to the default project instead of leaving it
      // invisible in the hierarchy.
      const projectId = asNullableString(data.project_id);
      const resolvedProjectId =
        projectId && (await exists(tx, "projects", projectId))
          ? projectId
          : await defaultProjectForTx(tx);
      let folderId = asNullableString(data.folder_id);
      if (folderId) {
        const folder = await tx.execute({
          sql: "select project_id from folders where id = ? limit 1",
          args: [folderId],
        });
        if (folder.rows[0]?.project_id !== resolvedProjectId) folderId = null;
      }
      await tx.execute({
        sql: `insert into boards (id, owner_id, project_id, folder_id, type, name, description, remember_viewport, position, created_at, updated_at)
              values (?, 'local-user', ?, ?, ?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                owner_id = 'local-user', project_id = excluded.project_id,
                folder_id = excluded.folder_id, type = excluded.type,
                name = excluded.name, description = excluded.description,
                remember_viewport = excluded.remember_viewport,
                position = excluded.position, updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          resolvedProjectId,
          folderId,
          asString(data.type, "kanban"),
          asString(data.name, "Untitled space"),
          asNullableString(data.description),
          asBoolean(data.remember_viewport) ? 1 : 0,
          asNumber(data.position),
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
    case "column": {
      const boardId = asString(data.board_id);
      if (!(await exists(tx, "boards", boardId))) return "Parent board no longer exists";
      await tx.execute({
        sql: `insert into columns (id, board_id, name, position, is_done, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                board_id = excluded.board_id, name = excluded.name, position = excluded.position,
                is_done = excluded.is_done, updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          boardId,
          asString(data.name, "Untitled"),
          asNumber(data.position),
          asBoolean(data.is_done) ? 1 : 0,
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
    case "label": {
      const boardId = asNullableString(data.board_id);
      const projectId = asNullableString(data.project_id);
      // Labels are global, project-scoped, or (legacy) board-scoped. Verify
      // whichever parent the payload names exists before inserting.
      if (boardId && !(await exists(tx, "boards", boardId))) {
        return "Parent board no longer exists";
      }
      if (projectId && !(await exists(tx, "projects", projectId))) {
        return "Parent project no longer exists";
      }
      await tx.execute({
        sql: `insert into labels (id, owner_id, board_id, project_id, name, color, created_at, updated_at)
              values (?, 'local-user', ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                board_id = excluded.board_id, project_id = excluded.project_id,
                name = excluded.name, color = excluded.color,
                updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          boardId,
          projectId,
          asString(data.name, "Label"),
          asString(data.color, "slate"),
          toMs(data.created_at, now),
          toMs(data.updated_at, toMs(data.created_at, now)),
        ],
      });
      return null;
    }
    case "task": {
      const taskId = change.entityId;
      const boardId = asString(data.board_id);
      const columnId = asString(data.column_id);
      if (!(await exists(tx, "boards", boardId))) return "Parent board no longer exists";
      if (!(await exists(tx, "columns", columnId))) return "Parent column no longer exists";

      const incomingCode = isTaskCode(data.code) ? data.code : null;
      const existingRow = await tx.execute({
        sql: "select code, assignee_id, owner_id from tasks where id = ? limit 1",
        args: [taskId],
      });
      const existingCode = asNullableString(existingRow.rows[0]?.code);
      // Legacy remote snapshots omit assignee_id/owner_id. Preserve the
      // existing historical people rather than erasing them; explicit null clears.
      const assigneeId = Object.hasOwn(data, "assignee_id")
        ? asNullableString(data.assignee_id)
        : asNullableString(existingRow.rows[0]?.assignee_id);
      const ownerId = Object.hasOwn(data, "owner_id")
        ? asNullableString(data.owner_id)
        : asNullableString(existingRow.rows[0]?.owner_id);

      // Longest of the local and incoming codes (never shrink); pre-feature
      // payloads with no code on either side get the derived base.
      let finalCode = longerTaskCode(existingCode, incomingCode) ?? deriveTaskCode(taskId);
      const corrections = new Set<string>();

      // Collision with a *different* task: reconcile the colliding group per
      // the canonical ascending-UUID rule before writing anything.
      const prefix = finalCode.slice(0, 6);
      const family = await tx.execute({
        sql: "select id, code from tasks where id <> ? and code is not null and code like ?",
        args: [taskId, `${prefix}%`],
      });
      if (family.rows.some((row) => String(row.code) === finalCode)) {
        const groupIds = [...family.rows.map((row) => String(row.id)), taskId];
        const assignments = canonicalTaskCodes(groupIds);
        finalCode = assignments.get(taskId)!;
        const current = new Map<string, string | null>();
        for (const row of family.rows) current.set(String(row.id), String(row.code));
        current.set(taskId, existingCode);
        const final = new Map<string, string>();
        for (const id of groupIds) final.set(id, assignments.get(id)!);
        for (const write of planTaskCodeWrites(current, final)) {
          await tx.execute({
            sql: "update tasks set code = ? where id = ?",
            args: [write.code, write.id],
          });
          if (write.id !== taskId) corrections.add(write.id);
        }
      }

      await tx.execute({
        sql: `insert into tasks (id, code, board_id, column_id, title, description, priority, complexity, due_date, assignee, assignee_id, owner_id, position, completed_at, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                code = excluded.code,
                board_id = excluded.board_id, column_id = excluded.column_id, title = excluded.title,
                description = excluded.description, priority = excluded.priority,
                complexity = excluded.complexity, due_date = excluded.due_date,
                assignee = excluded.assignee, assignee_id = excluded.assignee_id,
                owner_id = excluded.owner_id,
                position = excluded.position,
                completed_at = excluded.completed_at, updated_at = excluded.updated_at`,
        args: [
          taskId,
          finalCode,
          boardId,
          columnId,
          asString(data.title, "Untitled task"),
          asNullableString(data.description),
          asString(data.priority, "none"),
          asNullableString(data.complexity),
          asNullableString(data.due_date),
          asNullableString(data.assignee),
          assigneeId,
          ownerId,
          asNumber(data.position),
          data.completed_at === null || data.completed_at === undefined
            ? null
            : toMs(data.completed_at, now),
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });

      // Corrections make sure any divergence from the payload (adopted local
      // longer code, canonical re-coding, derived legacy code) propagates.
      if (incomingCode !== finalCode) corrections.add(taskId);
      for (const id of corrections) {
        await queueCurrentEntity(tx, "task", id);
      }
      return null;
    }
    case "task_label": {
      const taskId = asString(data.task_id);
      const labelId = asString(data.label_id);
      if (!(await exists(tx, "tasks", taskId))) return "Parent task no longer exists";
      if (!(await exists(tx, "labels", labelId))) return "Parent label no longer exists";
      await tx.execute({
        sql: "insert into task_labels (task_id, label_id) values (?, ?) on conflict do nothing",
        args: [taskId, labelId],
      });
      return null;
    }
    case "task_dependency": {
      const taskId = asString(data.task_id);
      const dependsOnTaskId = asString(data.depends_on_task_id);
      if (!(await exists(tx, "tasks", taskId))) return "Parent task no longer exists";
      if (!(await exists(tx, "tasks", dependsOnTaskId))) return "Dependency task no longer exists";
      await tx.execute({
        sql: "insert into task_dependencies (task_id, depends_on_task_id) values (?, ?) on conflict do nothing",
        args: [taskId, dependsOnTaskId],
      });
      return null;
    }
    case "subtask": {
      const taskId = asString(data.task_id);
      if (!(await exists(tx, "tasks", taskId))) return "Parent task no longer exists";
      await tx.execute({
        sql: `insert into subtasks (id, task_id, title, completed, position, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                task_id = excluded.task_id, title = excluded.title, completed = excluded.completed,
                position = excluded.position, updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          taskId,
          asString(data.title, "Subtask"),
          asBoolean(data.completed) ? 1 : 0,
          asNumber(data.position),
          toMs(data.created_at, now),
          toMs(data.updated_at, toMs(data.created_at, now)),
        ],
      });
      return null;
    }
    case "comment": {
      const taskId = asNullableString(data.task_id);
      const whiteboardId = asNullableString(data.whiteboard_id);
      const noteId = asNullableString(data.note_id);
      if (taskId && !(await exists(tx, "tasks", taskId))) return "Parent task no longer exists";
      if (whiteboardId && !(await exists(tx, "whiteboards", whiteboardId, "board_id"))) {
        return "Parent whiteboard no longer exists";
      }
      if (noteId && !(await exists(tx, "notes", noteId, "board_id"))) {
        return "Parent note no longer exists";
      }
      const rawParentId = asNullableString(data.parent_id);
      let parentId = rawParentId;
      if (rawParentId) {
        const root = await resolveCommentThreadRoot(rawParentId, async (commentId) => {
          const result = await tx.execute({
            sql: "select id, parent_id, created_at from comments where id = ?",
            args: [commentId],
          });
          const row = result.rows[0];
          if (!row) return undefined;
          return {
            id: String(row.id),
            parentId:
              row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
            createdAt: Number(row.created_at ?? 0),
          };
        });
        if (root) parentId = root.id;
      }
      await tx.execute({
        sql: `insert into comments (id, task_id, whiteboard_id, note_id, author, author_id, parent_id, body, deleted, edited, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                task_id = excluded.task_id, whiteboard_id = excluded.whiteboard_id, note_id = excluded.note_id,
                author = excluded.author, author_id = excluded.author_id, parent_id = excluded.parent_id,
                body = excluded.body, deleted = excluded.deleted, edited = excluded.edited,
                updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          taskId,
          whiteboardId,
          noteId,
          asString(data.author, "You"),
          asNullableString(data.author_id),
          parentId,
          asString(data.body, ""),
          asBoolean(data.deleted) ? 1 : 0,
          asBoolean(data.edited) ? 1 : 0,
          toMs(data.created_at, now),
          toMs(data.updated_at, toMs(data.created_at, now)),
        ],
      });
      return null;
    }
    case "whiteboard": {
      const boardId = asString(data.board_id, change.entityId);
      if (!(await exists(tx, "boards", boardId))) return "Parent board no longer exists";
      await tx.execute({
        sql: `insert into whiteboards (board_id, scene, updated_at)
              values (?, ?, ?)
              on conflict(board_id) do update set
                scene = excluded.scene, updated_at = excluded.updated_at`,
        args: [boardId, asString(data.scene, "{}"), toMs(data.updated_at, now)],
      });
      return null;
    }
    case "note": {
      const boardId = asString(data.board_id, change.entityId);
      if (!(await exists(tx, "boards", boardId))) return "Parent board no longer exists";
      await tx.execute({
        sql: `insert into notes (board_id, document, format, markdown, updated_at)
              values (?, ?, ?, ?, ?)
              on conflict(board_id) do update set
                document = excluded.document, format = excluded.format,
                markdown = excluded.markdown, updated_at = excluded.updated_at`,
        args: [
          boardId,
          asString(data.document, "[]"),
          asString(data.format, "rich") === "markdown" ? "markdown" : "rich",
          asNullableString(data.markdown),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
    case "task_image": {
      const taskId = asString(data.task_id);
      if (!(await exists(tx, "tasks", taskId))) return "Parent task no longer exists";
      await tx.execute({
        sql: `insert into task_images (id, task_id, url, name, position, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                task_id = excluded.task_id, url = excluded.url, name = excluded.name,
                position = excluded.position, updated_at = excluded.updated_at`,
        args: [
          change.entityId,
          taskId,
          asString(data.url, ""),
          asNullableString(data.name),
          asNumber(data.position),
          toMs(data.created_at, now),
          toMs(data.updated_at, now),
        ],
      });
      return null;
    }
  }
}
