import type { Transaction } from "@libsql/client";

import { getClient } from "@/db";
import {
  applyUpsert,
  deleteEntity,
  junctionRowExists,
  localTimestamp,
  queueCurrentEntity,
} from "@/sync/apply";
import {
  assertSyncEntityType,
  type LocalConflictView,
  type RemoteConflict,
  type RemoteEntitySnapshot,
  type SyncEntityType,
} from "@/sync/contract";
import {
  asNullableString,
  asString,
  longerTaskCode,
  nowMs,
  parseJsonObject,
  stringifyJson,
  toMs,
} from "@/sync/helpers";

/**
 * The conflict inbox: listing, recording the server's snapshots, and both
 * resolution paths ("cloud" applies the winner through the apply module's
 * primitives; "local" requeues the local side against the latest revision).
 */

export async function listSyncConflicts(): Promise<LocalConflictView[]> {
  const client = getClient();
  const result = await client.execute(
    `select * from sync_conflicts order by created_at desc, id desc`,
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    entityType: assertSyncEntityType(String(row.entity_type)),
    entityId: String(row.entity_id),
    incomingDeleted: Number(row.local_deleted) === 1,
    incomingData: parseJsonObject(row.local_data),
    incomingUpdatedAt: new Date(Number(row.local_updated_at)).toISOString(),
    winningDeleted: Number(row.cloud_deleted) === 1,
    winningData: parseJsonObject(row.cloud_data),
    winningUpdatedAt: new Date(Number(row.cloud_updated_at)).toISOString(),
    revision: Number(row.winning_revision),
    createdAt: new Date(Number(row.created_at)).toISOString(),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    projectName: typeof row.project_name === "string" ? row.project_name : null,
    boardId: typeof row.board_id === "string" ? row.board_id : null,
    boardName: typeof row.board_name === "string" ? row.board_name : null,
    entityLabel: typeof row.entity_label === "string" ? row.entity_label : null,
  }));
}

interface ConflictContext {
  projectId: string | null;
  projectName: string | null;
  boardId: string | null;
  boardName: string | null;
  entityLabel: string | null;
}

async function conflictContext(
  tx: Transaction,
  entityType: SyncEntityType,
  entityId: string,
  data: Record<string, unknown>,
): Promise<ConflictContext> {
  const empty: ConflictContext = {
    projectId: null,
    projectName: null,
    boardId: null,
    boardName: null,
    entityLabel: null,
  };
  const boardContext = async (boardId: string): Promise<ConflictContext> => {
    const result = await tx.execute({
      sql: `select b.id as board_id, b.name as board_name,
                   p.id as project_id, p.name as project_name
            from boards b left join projects p on p.id = b.project_id
            where b.id = ? limit 1`,
      args: [boardId],
    });
    const row = result.rows[0];
    return {
      ...empty,
      boardId: typeof row?.board_id === "string" ? row.board_id : boardId,
      boardName: typeof row?.board_name === "string" ? row.board_name : null,
      projectId: typeof row?.project_id === "string" ? row.project_id : null,
      projectName: typeof row?.project_name === "string" ? row.project_name : null,
    };
  };
  const taskContext = async (taskId: string): Promise<ConflictContext> => {
    const result = await tx.execute({
      sql: `select t.board_id from tasks t where t.id = ? limit 1`,
      args: [taskId],
    });
    const boardId = result.rows[0]?.board_id;
    return typeof boardId === "string" ? boardContext(boardId) : empty;
  };

  switch (entityType) {
    case "project": {
      const result = await tx.execute({
        sql: "select name from projects where id = ? limit 1",
        args: [entityId],
      });
      const name =
        typeof result.rows[0]?.name === "string"
          ? result.rows[0].name
          : asNullableString(data.name);
      return {
        ...empty,
        projectId: entityId,
        projectName: name,
        entityLabel: name,
      };
    }
    case "folder": {
      const result = await tx.execute({
        sql: `select f.name, f.project_id, p.name as project_name
              from folders f left join projects p on p.id = f.project_id
              where f.id = ? limit 1`,
        args: [entityId],
      });
      const row = result.rows[0];
      return {
        ...empty,
        projectId:
          typeof row?.project_id === "string" ? row.project_id : asNullableString(data.project_id),
        projectName: typeof row?.project_name === "string" ? row.project_name : null,
        entityLabel: typeof row?.name === "string" ? row.name : asNullableString(data.name),
      };
    }
    case "board": {
      const context = await boardContext(entityId);
      return {
        ...context,
        entityLabel: context.boardName ?? asNullableString(data.name),
      };
    }
    case "whiteboard": {
      const context = await boardContext(asString(data.board_id, entityId));
      return {
        ...context,
        entityLabel: context.boardName ?? "Whiteboard",
      };
    }
    case "note": {
      const context = await boardContext(asString(data.board_id, entityId));
      return {
        ...context,
        entityLabel: context.boardName ?? "Note",
      };
    }
    case "column": {
      const context = await boardContext(asString(data.board_id));
      return { ...context, entityLabel: asNullableString(data.name) };
    }
    case "label": {
      const context = await boardContext(asString(data.board_id));
      return { ...context, entityLabel: asNullableString(data.name) };
    }
    case "task": {
      const context = await taskContext(entityId);
      return { ...context, entityLabel: asNullableString(data.title) };
    }
    case "task_label": {
      const context = await taskContext(asString(data.task_id));
      const labelId = asString(data.label_id, entityId.split(":", 2)[1] ?? "");
      const label = labelId
        ? await tx.execute({
            sql: "select name from labels where id = ? limit 1",
            args: [labelId],
          })
        : null;
      const name = typeof label?.rows[0]?.name === "string" ? label.rows[0].name : "Task label";
      return { ...context, entityLabel: name };
    }
    case "task_dependency": {
      const context = await taskContext(asString(data.task_id));
      const dependsOnId = asString(data.depends_on_task_id, entityId.split(":", 2)[1] ?? "");
      const dependency = dependsOnId
        ? await tx.execute({
            sql: "select title from tasks where id = ? limit 1",
            args: [dependsOnId],
          })
        : null;
      const name =
        typeof dependency?.rows[0]?.title === "string"
          ? dependency.rows[0].title
          : "Task dependency";
      return { ...context, entityLabel: name };
    }
    case "subtask": {
      const context = await taskContext(asString(data.task_id));
      return { ...context, entityLabel: asNullableString(data.title) };
    }
    case "comment": {
      const context = await taskContext(asString(data.task_id));
      return { ...context, entityLabel: asNullableString(data.body) };
    }
    case "task_image": {
      const taskId = asString(data.task_id, "");
      if (taskId) {
        const context = await taskContext(taskId);
        return {
          ...context,
          entityLabel: asNullableString(data.name) ?? "Task image",
        };
      }
      const result = await tx.execute({
        sql: "select task_id from task_images where id = ? limit 1",
        args: [entityId],
      });
      const fallback = result.rows[0]?.task_id;
      const context = typeof fallback === "string" ? await taskContext(fallback) : empty;
      return { ...context, entityLabel: "Task image" };
    }
  }
}

/**
 * Persist the server's conflict snapshots locally. The outbox row is removed
 * by the normal ack after this succeeds; pull then leaves the entity alone
 * until the user chooses a version.
 */
export async function recordSyncConflicts(conflicts: RemoteConflict[]): Promise<number> {
  if (conflicts.length === 0) return 0;
  const client = getClient();
  const tx = await client.transaction("write");
  try {
    let recorded = 0;
    for (const conflict of conflicts) {
      const entityType = assertSyncEntityType(conflict.entityType);
      const context = await conflictContext(
        tx,
        entityType,
        conflict.entityId,
        conflict.incomingData,
      );
      await tx.execute({
        sql: `insert into sync_conflicts
              (id, entity_type, entity_id, local_data, local_deleted, local_updated_at,
               cloud_data, cloud_deleted, cloud_updated_at, winning_revision,
               project_id, project_name, board_id, board_name, entity_label, created_at)
              values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              on conflict(id) do update set
                local_data = excluded.local_data, local_deleted = excluded.local_deleted,
                local_updated_at = excluded.local_updated_at,
                cloud_data = excluded.cloud_data, cloud_deleted = excluded.cloud_deleted,
                cloud_updated_at = excluded.cloud_updated_at,
                winning_revision = excluded.winning_revision,
                project_id = excluded.project_id, project_name = excluded.project_name,
                board_id = excluded.board_id, board_name = excluded.board_name,
                entity_label = excluded.entity_label`,
        args: [
          conflict.id,
          entityType,
          conflict.entityId,
          stringifyJson(conflict.incomingData),
          conflict.incomingDeleted ? 1 : 0,
          toMs(conflict.incomingUpdatedAt, nowMs()),
          stringifyJson(conflict.winningData),
          conflict.winningDeleted ? 1 : 0,
          toMs(conflict.winningUpdatedAt, nowMs()),
          Math.trunc(conflict.revision),
          context.projectId,
          context.projectName,
          context.boardId,
          context.boardName,
          context.entityLabel,
          toMs(conflict.createdAt, nowMs()),
        ],
      });
      recorded += 1;
    }
    await tx.commit();
    return recorded;
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

/** Apply the latest cloud snapshot and discard the local conflicting edit. */
export async function applyCloudConflict(
  conflictId: string,
  latest?: RemoteEntitySnapshot,
): Promise<void> {
  const client = getClient();
  const tx = await client.transaction("write");
  try {
    const result = await tx.execute({
      sql: "select * from sync_conflicts where id = ? limit 1",
      args: [conflictId],
    });
    const row = result.rows[0];
    if (!row) throw new Error("Conflict not found.");
    const entityType = assertSyncEntityType(String(row.entity_type));
    const entityId = String(row.entity_id);
    const deleted = latest?.deleted ?? Number(row.cloud_deleted) === 1;
    const data = latest?.data ?? parseJsonObject(row.cloud_data);
    const revision = latest?.revision ?? Number(row.winning_revision);
    const updatedAt = latest?.updatedAt ?? new Date(Number(row.cloud_updated_at)).toISOString();

    await tx.execute("update sync_state set applying = 1 where id = 1");
    await tx.execute({
      sql: "delete from sync_changes where entity_type = ? and entity_id = ?",
      args: [entityType, entityId],
    });

    if (deleted) {
      await deleteEntity(tx, {
        entityType,
        entityId,
        deleted: true,
        data,
        updatedAt,
        revision,
      });
      await tx.execute({
        sql: "delete from sync_entity_revisions where entity_type = ? and entity_id = ?",
        args: [entityType, entityId],
      });
    } else {
      const reason = await applyUpsert(tx, {
        entityType,
        entityId,
        deleted: false,
        data,
        updatedAt,
        revision,
      });
      if (reason) throw new Error(reason);
      await tx.execute({
        sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
              values (?, ?, ?)
              on conflict(entity_type, entity_id) do update set revision = excluded.revision`,
        args: [entityType, entityId, Math.trunc(revision)],
      });
    }

    await tx.execute({
      sql: "delete from sync_conflicts where id = ?",
      args: [conflictId],
    });
    await tx.execute("update sync_state set applying = 0 where id = 1");
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

/** Requeue the local side of a conflict against the latest cloud revision. */
export async function keepLocalConflict(conflictId: string, latestRevision: number): Promise<void> {
  if (!Number.isInteger(latestRevision) || latestRevision < 0) {
    throw new Error("latestRevision must be a non-negative integer.");
  }
  const client = getClient();
  const tx = await client.transaction("write");
  try {
    const result = await tx.execute({
      sql: "select * from sync_conflicts where id = ? limit 1",
      args: [conflictId],
    });
    const row = result.rows[0];
    if (!row) throw new Error("Conflict not found.");
    const entityType = assertSyncEntityType(String(row.entity_type));
    const entityId = String(row.entity_id);
    const localDeleted = Number(row.local_deleted) === 1;
    const localData = parseJsonObject(row.local_data);
    const localUpdatedAt = Number(row.local_updated_at);
    const cloudData = parseJsonObject(row.cloud_data);

    // Requeue the CURRENT local entity state, not the frozen conflict
    // snapshot: an edit made after the conflict was recorded must survive
    // "keep this device's version". The frozen snapshot is only the fallback
    // for entities the current-state helper cannot snapshot.
    const currentUpdatedAt = await localTimestamp(tx, entityType, entityId);
    // Junction rows (task_label/task_dependency) have no `updated_at` column,
    // so localTimestamp cannot see them: check their composite keys directly.
    // A live junction must resolve toward a live row, never a tombstone.
    const junctionExists =
      currentUpdatedAt === null && (await junctionRowExists(tx, entityType, entityId));
    const rowExists = currentUpdatedAt !== null || junctionExists;

    await tx.execute("update sync_state set applying = 1 where id = 1");
    await tx.execute({
      sql: "delete from sync_changes where entity_type = ? and entity_id = ?",
      args: [entityType, entityId],
    });

    if (rowExists && entityType !== "task_label" && entityType !== "task_dependency") {
      // Snapshot the live local row and force the base to the current server
      // revision: the push then proves a sequential edit instead of re-
      // conflicting on the stale base the row was created against.
      await queueCurrentEntity(tx, entityType, entityId);
      await tx.execute({
        sql: "update sync_changes set base_revision = ? where entity_type = ? and entity_id = ?",
        args: [latestRevision, entityType, entityId],
      });

      // Task identifiers: the longer code survives conflict resolution — a
      // fresh local snapshot must never shorten an extended code.
      if (entityType === "task") {
        const codeRows = await tx.execute({
          sql: "select code as value from tasks where id = ?",
          args: [entityId],
        });
        const localCode = asNullableString(codeRows.rows[0]?.value);
        const cloudCode = asNullableString(cloudData.code);
        const longer = longerTaskCode(localCode, cloudCode);
        if (longer !== null && longer !== localCode) {
          await tx.execute({
            sql: "update tasks set code = ? where id = ?",
            args: [longer, entityId],
          });
          const queued = await tx.execute({
            sql: "select data from sync_changes where entity_type = 'task' and entity_id = ? limit 1",
            args: [entityId],
          });
          const queuedData = parseJsonObject(queued.rows[0]?.data);
          queuedData.code = longer;
          await tx.execute({
            sql: "update sync_changes set data = ? where entity_type = 'task' and entity_id = ?",
            args: [stringifyJson(queuedData), entityId],
          });
        }
      }
    } else if (!rowExists) {
      // The row was deleted locally after the conflict was recorded (or the
      // conflict was itself a deletion): queue a tombstone against the latest
      // revision so the deletion, not a stale resurrection, wins.
      await tx.execute({
        sql: `insert into sync_changes
                (entity_type, entity_id, deleted, data, updated_at, base_revision)
              values (?, ?, 1, '{}', ?, ?)`,
        args: [entityType, entityId, localDeleted ? localUpdatedAt : nowMs(), latestRevision],
      });
    } else {
      // Frozen snapshot (task_label/task_dependency have no current-state
      // helper; their natural keys are the snapshot's data).
      let outboundData = localData;
      let taskCodeUpdate: { taskId: string; code: string } | null = null;
      if (entityType === "task" && !localDeleted) {
        const localCode = asNullableString(localData.code);
        const cloudCode = asNullableString(cloudData.code);
        const longer = longerTaskCode(localCode, cloudCode);
        if (longer !== null && longer !== localCode) {
          outboundData = { ...localData, code: longer };
          taskCodeUpdate = { taskId: entityId, code: longer };
        }
      }
      if (taskCodeUpdate) {
        await tx.execute({
          sql: "update tasks set code = ? where id = ?",
          args: [taskCodeUpdate.code, taskCodeUpdate.taskId],
        });
      }
      await tx.execute({
        sql: `insert into sync_changes
                (entity_type, entity_id, deleted, data, updated_at, base_revision)
              values (?, ?, ?, ?, ?, ?)`,
        args: [
          entityType,
          entityId,
          localDeleted ? 1 : 0,
          stringifyJson(outboundData),
          localUpdatedAt,
          latestRevision,
        ],
      });
    }
    await tx.execute("update sync_state set applying = 0 where id = 1");
    await tx.execute({
      sql: `insert into sync_entity_revisions (entity_type, entity_id, revision)
            values (?, ?, ?)
            on conflict(entity_type, entity_id) do update set revision = excluded.revision`,
      args: [entityType, entityId, latestRevision],
    });
    await tx.execute({
      sql: "delete from sync_conflicts where id = ?",
      args: [conflictId],
    });
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}
