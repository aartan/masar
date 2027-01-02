import type { Client, Transaction } from "@libsql/client";

import { getClient } from "@/db";
import { resolveCommentRoots } from "@/lib/comment-threads";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { availableTaskCode } from "@/lib/server/task-codes";
import { exportWorkspaceFrom, type BackupQueryable } from "./export";
import type { BackupFile, BackupSummary, BackupWorkspace } from "./format";
import { canonicalJson, canonicalWorkspaceJson, parseBackup, summarizeBackup } from "./format";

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

/** Snapshot of the local-only sync bookkeeping tables. */
export interface RecoverySyncStateRow {
  id: number;
  device_id: string;
  remote_user_id: string | null;
  last_revision: number;
  last_synced_at: number | null;
  bootstrapped: number;
  applying: number;
}

export interface RecoverySyncChangeRow {
  id: number;
  entity_type: string;
  entity_id: string;
  deleted: number;
  data: string;
  updated_at: number;
  base_revision: number | null;
  created_at: number;
}

export interface RecoverySyncRevisionRow {
  entity_type: string;
  entity_id: string;
  revision: number;
}

export interface RecoverySyncConflictRow {
  id: string;
  entity_type: string;
  entity_id: string;
  local_data: string;
  local_deleted: number;
  local_updated_at: number;
  cloud_data: string;
  cloud_deleted: number;
  cloud_updated_at: number;
  winning_revision: number;
  project_id: string | null;
  project_name: string | null;
  board_id: string | null;
  board_name: string | null;
  entity_label: string | null;
  created_at: number;
}

export interface RecoverySyncData {
  state: RecoverySyncStateRow | null;
  changes: RecoverySyncChangeRow[];
  entityRevisions: RecoverySyncRevisionRow[];
  conflicts: RecoverySyncConflictRow[];
}

export type SyncRestoreExpectation =
  | { kind: "offline" }
  | { kind: "online-revisions"; revisions: RestoreRevisions }
  | { kind: "snapshot"; sync: RecoverySyncData };

export class RestoreVerificationError extends Error {
  constructor(message = "The restored workspace could not be verified.") {
    super(message);
    this.name = "RestoreVerificationError";
  }
}

export interface RestoreWorkspaceOptions {
  revisions?: RestoreRevisions | null;
  /** Restore exact local sync bookkeeping (used when recovering a snapshot). */
  sync?: RecoverySyncData | null;
  /** Internal safety switch; production restores are always verified. */
  verify?: boolean;
  /** Test seam invoked inside the transaction after writing, before commit. */
  hooks?: { beforeCommit?: (tx: Transaction) => Promise<void> };
}

/**
 * FK-safe deletion order. `images` and `image_cache` rows are removed by the
 * board foreign-key cascades; `task_labels` first because it has no id and no
 * timestamp columns.
 */
const DELETE_TABLES = [
  "task_dependencies",
  "task_labels",
  "comments",
  "subtasks",
  "task_images",
  "tasks",
  "task_drafts",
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

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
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

/**
 * Pre-feature backups have no task codes: derive them deterministically from
 * the preserved UUIDs, canonical collision-aware over the restored set. New
 * backups already carry their codes and pass through unchanged.
 */
function withDerivedTaskCodes(workspace: BackupWorkspace): BackupWorkspace {
  const taken = new Set<string>();
  for (const row of workspace.tasks) {
    if (row.code) taken.add(row.code);
  }
  const codes = new Map<string, string>();
  const missing = workspace.tasks
    .filter((row) => !row.code)
    .map((row) => row.id)
    .sort();
  for (const taskId of missing) {
    const code = availableTaskCode(taskId, taken);
    taken.add(code);
    codes.set(taskId, code);
  }
  return {
    ...workspace,
    tasks: workspace.tasks.map((row) => {
      const { assignee_id: assigneeId, owner_id: ownerId, ...rest } = row;
      return {
        ...rest,
        code: row.code ?? codes.get(row.id) ?? null,
        // Pre-assignment backups omit the optional fields; keep explicit nulls
        // out of the expected snapshot so it matches the exporter.
        ...(assigneeId ? { assignee_id: assigneeId } : {}),
        ...(ownerId ? { owner_id: ownerId } : {}),
      };
    }),
  };
}

/**
 * One-level comment threads: older backups may carry nested reply chains.
 * Canonicalize only parent_id in the expected/restored snapshot; every other
 * field (author, timestamps, body, edited/deleted flags) is preserved.
 */
function withCanonicalCommentThreads(workspace: BackupWorkspace): BackupWorkspace {
  const roots = resolveCommentRoots(
    workspace.comments.map((row) => ({
      id: row.id,
      parentId: row.parent_id ?? null,
      createdAt: toMs(row.created_at),
    })),
  );
  return {
    ...workspace,
    comments: workspace.comments.map((row) => {
      if (!row.parent_id) return row;
      const rootId = roots.get(row.id) ?? row.id;
      const parentId = rootId === row.id ? null : rootId;
      return parentId === row.parent_id ? row : { ...row, parent_id: parentId };
    }),
  };
}

async function insertWorkspaceRows(tx: Transaction, backup: BackupFile): Promise<void> {
  const workspace = withCanonicalCommentThreads(backup.workspace);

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
        "remember_viewport",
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
        row.remember_viewport ? 1 : 0,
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
      ["id", "owner_id", "board_id", "project_id", "name", "color", "created_at", "updated_at"],
      [
        row.id,
        LOCAL_USER_ID,
        row.board_id,
        row.project_id ?? null,
        row.name,
        row.color,
        toMs(row.created_at),
        row.updated_at,
      ],
    );
  }

  for (const row of withDerivedTaskCodes(workspace).tasks) {
    await insertRow(
      tx,
      "tasks",
      [
        "id",
        "code",
        "board_id",
        "column_id",
        "title",
        "description",
        "priority",
        "complexity",
        "due_date",
        "assignee",
        "assignee_id",
        "owner_id",
        "position",
        "completed_at",
        "created_at",
        "updated_at",
      ],
      [
        row.id,
        row.code ?? null,
        row.board_id,
        row.column_id,
        row.title,
        row.description,
        row.priority,
        row.complexity,
        row.due_date,
        row.assignee,
        row.assignee_id ?? null,
        row.owner_id ?? null,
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

  for (const row of workspace.task_dependencies) {
    await insertRow(
      tx,
      "task_dependencies",
      ["task_id", "depends_on_task_id"],
      [row.task_id, row.depends_on_task_id],
    );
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
      [
        "id",
        "task_id",
        "whiteboard_id",
        "note_id",
        "author",
        "author_id",
        "parent_id",
        "body",
        "deleted",
        "edited",
        "created_at",
        "updated_at",
      ],
      [
        row.id,
        row.task_id,
        row.whiteboard_id ?? null,
        row.note_id ?? null,
        row.author,
        row.author_id ?? null,
        row.parent_id ?? null,
        row.body,
        row.deleted ? 1 : 0,
        row.edited ? 1 : 0,
        toMs(row.created_at),
        row.updated_at,
      ],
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

/** Read the local-only sync bookkeeping tables for a recovery snapshot. */
export async function readSyncData(queryable: BackupQueryable): Promise<RecoverySyncData> {
  const stateResult = await queryable.execute(
    `select id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying
     from sync_state where id = 1 limit 1`,
  );
  const stateRow = stateResult.rows[0];
  const state: RecoverySyncStateRow | null = stateRow
    ? {
        id: asNumber(stateRow.id, 1),
        device_id: asString(stateRow.device_id),
        remote_user_id: asNullableString(stateRow.remote_user_id),
        last_revision: asNumber(stateRow.last_revision),
        last_synced_at: asNullableNumber(stateRow.last_synced_at),
        bootstrapped: asNumber(stateRow.bootstrapped),
        applying: asNumber(stateRow.applying),
      }
    : null;

  const changesResult = await queryable.execute(
    `select id, entity_type, entity_id, deleted, data, updated_at, base_revision, created_at
     from sync_changes order by id`,
  );
  const changes: RecoverySyncChangeRow[] = changesResult.rows.map((row) => ({
    id: asNumber(row.id),
    entity_type: asString(row.entity_type),
    entity_id: asString(row.entity_id),
    deleted: asNumber(row.deleted),
    data: asString(row.data, "{}"),
    updated_at: asNumber(row.updated_at),
    base_revision: asNullableNumber(row.base_revision),
    created_at: asNumber(row.created_at),
  }));

  const revisionsResult = await queryable.execute(
    `select entity_type, entity_id, revision
     from sync_entity_revisions order by entity_type, entity_id`,
  );
  const entityRevisions: RecoverySyncRevisionRow[] = revisionsResult.rows.map((row) => ({
    entity_type: asString(row.entity_type),
    entity_id: asString(row.entity_id),
    revision: asNumber(row.revision),
  }));

  const conflictsResult = await queryable.execute(
    `select id, entity_type, entity_id, local_data, local_deleted, local_updated_at,
            cloud_data, cloud_deleted, cloud_updated_at, winning_revision,
            project_id, project_name, board_id, board_name, entity_label, created_at
     from sync_conflicts order by id`,
  );
  const conflicts: RecoverySyncConflictRow[] = conflictsResult.rows.map((row) => ({
    id: asString(row.id),
    entity_type: asString(row.entity_type),
    entity_id: asString(row.entity_id),
    local_data: asString(row.local_data, "{}"),
    local_deleted: asNumber(row.local_deleted),
    local_updated_at: asNumber(row.local_updated_at),
    cloud_data: asString(row.cloud_data, "{}"),
    cloud_deleted: asNumber(row.cloud_deleted),
    cloud_updated_at: asNumber(row.cloud_updated_at),
    winning_revision: asNumber(row.winning_revision),
    project_id: asNullableString(row.project_id),
    project_name: asNullableString(row.project_name),
    board_id: asNullableString(row.board_id),
    board_name: asNullableString(row.board_name),
    entity_label: asNullableString(row.entity_label),
    created_at: asNumber(row.created_at),
  }));

  return { state, changes, entityRevisions, conflicts };
}

async function writeSyncData(tx: Transaction, sync: RecoverySyncData): Promise<void> {
  await tx.execute("delete from sync_changes");
  await tx.execute("delete from sync_conflicts");
  await tx.execute("delete from sync_entity_revisions");
  await tx.execute("delete from sync_state where id = 1");

  if (sync.state) {
    await tx.execute({
      sql: `insert into sync_state
              (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
            values (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        sync.state.id,
        sync.state.device_id,
        sync.state.remote_user_id,
        sync.state.last_revision,
        sync.state.last_synced_at,
        sync.state.bootstrapped,
        sync.state.applying,
      ],
    });
  }

  for (const row of sync.changes) {
    await tx.execute({
      sql: `insert into sync_changes
              (id, entity_type, entity_id, deleted, data, updated_at, base_revision, created_at)
            values (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        row.id,
        row.entity_type,
        row.entity_id,
        row.deleted,
        row.data,
        row.updated_at,
        row.base_revision,
        row.created_at,
      ],
    });
  }

  for (const row of sync.entityRevisions) {
    await tx.execute({
      sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
            values (?, ?, ?)`,
      args: [row.entity_type, row.entity_id, row.revision],
    });
  }

  for (const row of sync.conflicts) {
    await tx.execute({
      sql: `insert into sync_conflicts
              (id, entity_type, entity_id, local_data, local_deleted, local_updated_at,
               cloud_data, cloud_deleted, cloud_updated_at, winning_revision,
               project_id, project_name, board_id, board_name, entity_label, created_at)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        row.id,
        row.entity_type,
        row.entity_id,
        row.local_data,
        row.local_deleted,
        row.local_updated_at,
        row.cloud_data,
        row.cloud_deleted,
        row.cloud_updated_at,
        row.winning_revision,
        row.project_id,
        row.project_name,
        row.board_id,
        row.board_name,
        row.entity_label,
        row.created_at,
      ],
    });
  }
}

function normalizeSyncData(sync: RecoverySyncData): RecoverySyncData {
  return {
    state: sync.state
      ? {
          id: asNumber(sync.state.id, 1),
          device_id: asString(sync.state.device_id),
          remote_user_id: asNullableString(sync.state.remote_user_id),
          last_revision: asNumber(sync.state.last_revision),
          last_synced_at: asNullableNumber(sync.state.last_synced_at),
          bootstrapped: asNumber(sync.state.bootstrapped),
          applying: asNumber(sync.state.applying),
        }
      : null,
    changes: [...sync.changes]
      .map((row) => ({
        id: asNumber(row.id),
        entity_type: asString(row.entity_type),
        entity_id: asString(row.entity_id),
        deleted: asNumber(row.deleted),
        data: asString(row.data, "{}"),
        updated_at: asNumber(row.updated_at),
        base_revision: asNullableNumber(row.base_revision),
        created_at: asNumber(row.created_at),
      }))
      .sort((left, right) => left.id - right.id),
    entityRevisions: [...sync.entityRevisions]
      .map((row) => ({
        entity_type: asString(row.entity_type),
        entity_id: asString(row.entity_id),
        revision: asNumber(row.revision),
      }))
      .sort((left, right) => {
        const typeOrder = left.entity_type.localeCompare(right.entity_type);
        if (typeOrder !== 0) return typeOrder;
        return left.entity_id.localeCompare(right.entity_id);
      }),
    conflicts: [...sync.conflicts]
      .map((row) => ({
        id: asString(row.id),
        entity_type: asString(row.entity_type),
        entity_id: asString(row.entity_id),
        local_data: asString(row.local_data, "{}"),
        local_deleted: asNumber(row.local_deleted),
        local_updated_at: asNumber(row.local_updated_at),
        cloud_data: asString(row.cloud_data, "{}"),
        cloud_deleted: asNumber(row.cloud_deleted),
        cloud_updated_at: asNumber(row.cloud_updated_at),
        winning_revision: asNumber(row.winning_revision),
        project_id: asNullableString(row.project_id),
        project_name: asNullableString(row.project_name),
        board_id: asNullableString(row.board_id),
        board_name: asNullableString(row.board_name),
        entity_label: asNullableString(row.entity_label),
        created_at: asNumber(row.created_at),
      }))
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
  };
}

function revisionsFromEntities(entities: RestoreEntityRevision[]): RecoverySyncRevisionRow[] {
  return entities
    .map((entity) => ({
      entity_type: entity.entityType,
      entity_id: entity.entityId,
      revision: Math.trunc(entity.revision),
    }))
    .sort((left, right) => {
      const typeOrder = left.entity_type.localeCompare(right.entity_type);
      if (typeOrder !== 0) return typeOrder;
      return left.entity_id.localeCompare(right.entity_id);
    });
}

/**
 * Verify the persisted workspace rows, relationships and sync bookkeeping
 * against the expected restored state. Runs inside the restore transaction
 * before commit so a mismatch rolls back automatically, and can be run again
 * after commit as an extra durability check.
 */
export async function verifyRestoredState(
  queryable: BackupQueryable,
  backup: BackupFile,
  expectation: SyncRestoreExpectation,
): Promise<void> {
  const exported = await exportWorkspaceFrom(queryable, new Date(0), {
    name: "masar",
    version: "verify",
  });
  if (
    canonicalWorkspaceJson(exported.workspace) !==
    canonicalWorkspaceJson(withCanonicalCommentThreads(withDerivedTaskCodes(backup.workspace)))
  ) {
    throw new RestoreVerificationError(
      "The restored workspace does not match the backup contents.",
    );
  }
  try {
    parseBackup(exported);
  } catch (error) {
    throw new RestoreVerificationError(
      `The restored workspace failed integrity validation: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const foreignKeys = await queryable.execute("pragma foreign_key_check");
  if (foreignKeys.rows.length > 0) {
    throw new RestoreVerificationError(
      "The restored workspace contains rows that reference missing records.",
    );
  }

  const actualSync = normalizeSyncData(await readSyncData(queryable));
  if (expectation.kind === "snapshot") {
    const expectedSync = normalizeSyncData(expectation.sync);
    if (canonicalJson(actualSync) !== canonicalJson(expectedSync)) {
      throw new RestoreVerificationError(
        "The recovered sync bookkeeping does not match the recovery snapshot.",
      );
    }
    return;
  }

  if (expectation.kind === "offline") {
    if (
      actualSync.state !== null ||
      actualSync.changes.length > 0 ||
      actualSync.conflicts.length > 0 ||
      actualSync.entityRevisions.length > 0
    ) {
      throw new RestoreVerificationError(
        "The restored offline workspace left unexpected sync bookkeeping behind.",
      );
    }
    return;
  }

  const state = actualSync.state;
  if (
    !state ||
    state.last_revision !== Math.trunc(expectation.revisions.workspaceRevision) ||
    state.bootstrapped !== 1 ||
    state.applying !== 0
  ) {
    throw new RestoreVerificationError(
      "The restored sync cursor does not match the server revision.",
    );
  }
  if (actualSync.changes.length > 0 || actualSync.conflicts.length > 0) {
    throw new RestoreVerificationError(
      "The restored sync mirror still contains pending changes or conflicts.",
    );
  }
  const expectedRevisions = revisionsFromEntities(expectation.revisions.entities);
  if (canonicalJson(actualSync.entityRevisions) !== canonicalJson(expectedRevisions)) {
    throw new RestoreVerificationError(
      "The restored entity revisions do not match the server revisions.",
    );
  }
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
export async function restoreWorkspaceAtomic(
  backup: BackupFile,
  options: RestoreWorkspaceOptions = {},
): Promise<void> {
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

    let expectation: SyncRestoreExpectation;
    if (options.sync) {
      await writeSyncData(tx, options.sync);
      expectation = { kind: "snapshot", sync: options.sync };
    } else {
      await applySyncBookkeeping(tx, options.revisions ?? null);
      expectation = options.revisions
        ? { kind: "online-revisions", revisions: options.revisions }
        : { kind: "offline" };
    }

    if (options.verify !== false) {
      await verifyRestoredState(tx, backup, expectation);
    }
    if (options.hooks?.beforeCommit) {
      await options.hooks.beforeCommit(tx);
    }

    await tx.commit();
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      /* the transaction may already be closed */
    }
    throw error;
  } finally {
    tx.close();
  }
}

/** Verify the committed database through a fresh read transaction. */
export async function verifyRestoredStateRead(
  client: Client,
  backup: BackupFile,
  expectation: SyncRestoreExpectation,
): Promise<void> {
  const tx = await client.transaction("read");
  try {
    await verifyRestoredState(tx, backup, expectation);
    await tx.commit();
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

export async function restoreWorkspace(
  backup: BackupFile,
  options: { revisions?: RestoreRevisions | null } = {},
): Promise<BackupSummary> {
  await restoreWorkspaceAtomic(backup, {
    revisions: options.revisions ?? null,
    verify: true,
  });
  return summarizeBackup(backup);
}
