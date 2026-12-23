import type { Client, Transaction } from "@libsql/client";

import { getClient } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import type { BackupFile, BackupSummary } from "./format";
import { summarizeBackup } from "./format";

export interface RestoreEntityRevision {
  entityType: string;
  entityId: string;
  revision: number;
}

/**
 * Server-assigned revisions for an online restore. When present, the local
 * entity revision table is re-seeded so future local edits push with the
 * correct causal base instead of surfacing as phantom conflicts.
 */
export interface RestoreRevisions {
  workspaceRevision: number;
  entities: RestoreEntityRevision[];
}

/**
 * FK-safe deletion order. `images` and `image_cache` rows are removed by the
 * board foreign-key cascades; `task_labels` first because it has no id and no
 * timestamp columns.
 */
const DELETE_TABLES = [
  "task_labels",
  "comments",
  "subtasks",
  "task_images",
  "tasks",
  "labels",
  "columns",
  "notes",
  "whiteboards",
  "boards",
  "folders",
  "projects",
] as const;

function toMs(value: number): number {
  return Math.trunc(value);
}

async function insertRow(
  tx: Transaction,
  table: string,
  columns: string[],
  values: Array<string | number | null>,
): Promise<void> {
  const placeholders = columns.map(() => "?").join(", ");
  await tx.execute({
    sql: `insert into ${table} (${columns.join(", ")}) values (${placeholders})`,
    args: values,
  });
}

/** Sort folders so every parent is inserted before its children. */
function orderFoldersParentFirst(
  folders: BackupFile["workspace"]["folders"],
): BackupFile["workspace"]["folders"] {
  const remaining = new Map(folders.map((folder) => [folder.id, folder]));
  const ordered: BackupFile["workspace"]["folders"] = [];
  while (remaining.size > 0) {
    let progressed = false;
    for (const [id, folder] of remaining) {
      if (folder.parent_id === null || !remaining.has(folder.parent_id)) {
        ordered.push(folder);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      // Cyclic or corrupt input; emit the rest in map order so the explicit
      // foreign key failure surfaces a clear error instead of an infinite loop.
      ordered.push(...remaining.values());
      break;
    }
  }
  return ordered;
}

async function insertWorkspaceRows(tx: Transaction, backup: BackupFile): Promise<void> {
  const workspace = backup.workspace;

  for (const row of workspace.projects) {
    await insertRow(
      tx,
      "projects",
      [
        "id",
        "owner_id",
        "name",
        "description",
        "position",
        "archived",
        "archived_at",
        "created_at",
        "updated_at",
      ],
      [
        row.id,
        LOCAL_USER_ID,
        row.name,
        row.description,
        row.position,
        row.archived ? 1 : 0,
        row.archived_at,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of orderFoldersParentFirst(workspace.folders)) {
    await insertRow(
      tx,
      "folders",
      ["id", "owner_id", "project_id", "parent_id", "name", "position", "created_at", "updated_at"],
      [
        row.id,
        LOCAL_USER_ID,
        row.project_id,
        row.parent_id,
        row.name,
        row.position,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of workspace.boards) {
    await insertRow(
      tx,
      "boards",
      [
        "id",
        "owner_id",
        "project_id",
        "folder_id",
        "type",
        "name",
        "description",
        "position",
        "created_at",
        "updated_at",
      ],
      [
        row.id,
        LOCAL_USER_ID,
        row.project_id,
        row.folder_id,
        row.type,
        row.name,
        row.description,
        row.position,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of workspace.columns) {
    await insertRow(
      tx,
      "columns",
      ["id", "board_id", "name", "position", "is_done", "created_at", "updated_at"],
      [
        row.id,
        row.board_id,
        row.name,
        row.position,
        row.is_done ? 1 : 0,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of workspace.labels) {
    await insertRow(
      tx,
      "labels",
      ["id", "board_id", "name", "color", "created_at", "updated_at"],
      [row.id, row.board_id, row.name, row.color, toMs(row.created_at), row.updated_at],
    );
  }

  for (const row of workspace.tasks) {
    await insertRow(
      tx,
      "tasks",
      [
        "id",
        "board_id",
        "column_id",
        "title",
        "description",
        "priority",
        "complexity",
        "due_date",
        "assignee",
        "position",
        "completed_at",
        "created_at",
        "updated_at",
      ],
      [
        row.id,
        row.board_id,
        row.column_id,
        row.title,
        row.description,
        row.priority,
        row.complexity,
        row.due_date,
        row.assignee,
        row.position,
        row.completed_at,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of workspace.task_images) {
    await insertRow(
      tx,
      "task_images",
      ["id", "task_id", "url", "name", "position", "created_at", "updated_at"],
      [
        row.id,
        row.task_id,
        row.url,
        row.name,
        row.position,
        toMs(row.created_at),
        toMs(row.updated_at),
      ],
    );
  }

  for (const row of workspace.task_labels) {
    await insertRow(tx, "task_labels", ["task_id", "label_id"], [row.task_id, row.label_id]);
  }

  for (const row of workspace.subtasks) {
    await insertRow(
      tx,
      "subtasks",
      ["id", "task_id", "title", "completed", "position", "created_at", "updated_at"],
      [
        row.id,
        row.task_id,
        row.title,
        row.completed ? 1 : 0,
        row.position,
        toMs(row.created_at),
        row.updated_at,
      ],
    );
  }

  for (const row of workspace.comments) {
    await insertRow(
      tx,
      "comments",
      ["id", "task_id", "author", "body", "created_at", "updated_at"],
      [row.id, row.task_id, row.author, row.body, toMs(row.created_at), row.updated_at],
    );
  }

  for (const row of workspace.whiteboards) {
    await insertRow(
      tx,
      "whiteboards",
      ["board_id", "scene", "updated_at"],
      [row.board_id, row.scene, toMs(row.updated_at)],
    );
  }

  for (const row of workspace.notes) {
    await insertRow(
      tx,
      "notes",
      ["board_id", "document", "format", "markdown", "updated_at"],
      [row.board_id, row.document, row.format, row.markdown, toMs(row.updated_at)],
    );
  }
}

async function applySyncBookkeeping(
  tx: Transaction,
  revisions: RestoreRevisions | null,
): Promise<void> {
  await tx.execute("delete from sync_changes");
  await tx.execute("delete from sync_conflicts");
  await tx.execute("delete from sync_entity_revisions");

  if (!revisions) {
    // Offline restore: the local workspace is never synced. Remove the state
    // row so a later premium import bootstraps cleanly from the restored rows.
    await tx.execute("delete from sync_state where id = 1");
    return;
  }

  for (const entity of revisions.entities) {
    await tx.execute({
      sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
            values (?, ?, ?)
            on conflict(entity_type, entity_id) do update set revision = excluded.revision`,
      args: [entity.entityType, entity.entityId, Math.trunc(entity.revision)],
    });
  }

  await tx.execute({
    sql: `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
          select 1, coalesce((select device_id from sync_state where id = 1), ''),
                 coalesce((select remote_user_id from sync_state where id = 1), null),
                 ?, ?, 1, 0
          on conflict(id) do update set
            last_revision = excluded.last_revision,
            last_synced_at = excluded.last_synced_at,
            bootstrapped = 1,
            applying = 0`,
    args: [Math.trunc(revisions.workspaceRevision), Date.now()],
  });
}

/**
 * Replace the active workspace with the contents of a validated backup.
 *
 * Runs in a single transaction so a failure leaves the previous workspace
 * untouched. `sync_state.applying` is set to 1 for the duration, which
 * suppresses the sync triggers: restored rows must never be re-queued as
 * outbox changes (in online mode the cloud already has them; in offline mode
 * there is nothing to sync).
 */
export async function restoreWorkspace(
  backup: BackupFile,
  options: { revisions?: RestoreRevisions | null } = {},
): Promise<BackupSummary> {
  // Restored rows reference the implicit local account, so the row must exist
  // before the first insert. Mirrors normally have it from the sync routes;
  // a fresh local database may not.
  await getLocalUser();
  const client: Client = getClient();
  const tx = await client.transaction("write");
  try {
    await tx.execute({
      sql: `insert into sync_state (id, device_id, last_revision, bootstrapped, applying)
            values (1, '', 0, 0, 1)
            on conflict(id) do update set applying = 1`,
    });

    for (const table of DELETE_TABLES) {
      await tx.execute(`delete from ${table}`);
    }

    await insertWorkspaceRows(tx, backup);
    await applySyncBookkeeping(tx, options.revisions ?? null);

    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
  return summarizeBackup(backup);
}
