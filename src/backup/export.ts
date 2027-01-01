import type { Client } from "@libsql/client";

import type { BackupFile } from "./format";

/** Anything that can execute SQL: a client or an open transaction. */
export type BackupQueryable = Pick<Client, "execute">;

/**
 * Read every workspace table from the active database and build a backup
 * document. Rows keep their original ids, relationships and epoch-millisecond
 * timestamps. `owner_id` is intentionally not exported: a restored workspace
 * always belongs to the active workspace owner.
 */

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function asBoolean(value: unknown): boolean {
  return Number(value) === 1 || value === true;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

export async function exportWorkspaceFrom(
  client: BackupQueryable,
  exportedAt = new Date(),
  app: { name: string; version: string } = { name: "masar", version: "unknown" },
): Promise<BackupFile> {
  const projects = await client.execute(
    `select id, name, description, position, archived, archived_at, created_at, updated_at
     from projects order by position, created_at, id`,
  );
  const folders = await client.execute(
    `select id, project_id, parent_id, name, position, created_at, updated_at
     from folders order by position, created_at, id`,
  );
  const boards = await client.execute(
    `select id, project_id, folder_id, type, name, description, remember_viewport, position, created_at, updated_at
     from boards order by position, created_at, id`,
  );
  const columns = await client.execute(
    `select id, board_id, name, position, is_done, created_at, updated_at
     from columns order by board_id, position, id`,
  );
  const labels = await client.execute(
    `select id, owner_id, board_id, project_id, name, color, created_at, updated_at
     from labels order by project_id, board_id, name, id`,
  );
  const tasks = await client.execute(
    `select id, code, board_id, column_id, title, description, priority, complexity, due_date,
            assignee, assignee_id, owner_id, position, completed_at, created_at, updated_at
     from tasks order by board_id, column_id, position, id`,
  );
  const taskImages = await client.execute(
    `select id, task_id, url, name, position, created_at, updated_at
     from task_images order by task_id, position, id`,
  );
  const taskLabels = await client.execute(
    `select task_id, label_id from task_labels order by task_id, label_id`,
  );
  const taskDependencies = await client.execute(
    `select task_id, depends_on_task_id from task_dependencies order by task_id, depends_on_task_id`,
  );
  const subtasks = await client.execute(
    `select id, task_id, title, completed, position, created_at, updated_at
     from subtasks order by task_id, position, id`,
  );
  const comments = await client.execute(
    `select id, task_id, whiteboard_id, note_id, author, author_id, parent_id, body, deleted,
            edited, created_at, updated_at
     from comments order by task_id, whiteboard_id, note_id, created_at, id`,
  );
  const whiteboards = await client.execute(
    `select board_id, scene, updated_at from whiteboards order by board_id`,
  );
  const notes = await client.execute(
    `select board_id, document, format, markdown, updated_at from notes order by board_id`,
  );

  return {
    format: "masar-backup",
    version: 1,
    exportedAt: exportedAt.toISOString(),
    app,
    workspace: {
      projects: projects.rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        description: asNullableString(row.description),
        position: asNumber(row.position),
        archived: asBoolean(row.archived),
        archived_at: asNullableNumber(row.archived_at),
        created_at: asNumber(row.created_at),
        updated_at: asNumber(row.updated_at),
      })),
      folders: folders.rows.map((row) => ({
        id: String(row.id),
        project_id: String(row.project_id),
        parent_id: asNullableString(row.parent_id),
        name: String(row.name),
        position: asNumber(row.position),
        created_at: asNumber(row.created_at),
        updated_at: asNumber(row.updated_at),
      })),
      boards: boards.rows.map((row) => ({
        id: String(row.id),
        project_id: asNullableString(row.project_id),
        folder_id: asNullableString(row.folder_id),
        type: String(row.type) as "kanban" | "whiteboard" | "note",
        name: String(row.name),
        description: asNullableString(row.description),
        position: asNumber(row.position),
        created_at: asNumber(row.created_at),
        updated_at: asNumber(row.updated_at),
      })),
      columns: columns.rows.map((row) => ({
        id: String(row.id),
        board_id: String(row.board_id),
        name: String(row.name),
        position: asNumber(row.position),
        is_done: asBoolean(row.is_done),
        created_at: asNumber(row.created_at),
        updated_at: asNumber(row.updated_at),
      })),
      labels: labels.rows.map((row) => ({
        id: String(row.id),
        owner_id: asNullableString(row.owner_id),
        board_id: asNullableString(row.board_id),
        project_id: asNullableString(row.project_id),
        name: String(row.name),
        color: String(row.color),
        created_at: asNumber(row.created_at),
        updated_at: asNullableNumber(row.updated_at),
      })),
      tasks: tasks.rows.map((row) => {
        const assigneeId = asNullableString(row.assignee_id);
        const ownerId = asNullableString(row.owner_id);
        return {
          id: String(row.id),
          code: asNullableString(row.code),
          board_id: String(row.board_id),
          column_id: String(row.column_id),
          title: String(row.title),
          description: asNullableString(row.description),
          priority: String(row.priority),
          complexity: asNullableString(row.complexity) as "XS" | "S" | "M" | "L" | "XL" | null,
          due_date: asNullableString(row.due_date),
          assignee: asNullableString(row.assignee),
          // Omit null so pre-assignment backups keep an identical round-trip.
          ...(assigneeId ? { assignee_id: assigneeId } : {}),
          ...(ownerId ? { owner_id: ownerId } : {}),
          position: asNumber(row.position),
          completed_at: asNullableNumber(row.completed_at),
          created_at: asNumber(row.created_at),
          updated_at: asNumber(row.updated_at),
        };
      }),
      task_images: taskImages.rows.map((row) => ({
        id: String(row.id),
        task_id: String(row.task_id),
        url: String(row.url),
        name: asNullableString(row.name),
        position: asNumber(row.position),
        created_at: asNumber(row.created_at),
        updated_at: asNumber(row.updated_at),
      })),
      task_labels: taskLabels.rows.map((row) => ({
        task_id: String(row.task_id),
        label_id: String(row.label_id),
      })),
      task_dependencies: taskDependencies.rows.map((row) => ({
        task_id: String(row.task_id),
        depends_on_task_id: String(row.depends_on_task_id),
      })),
      subtasks: subtasks.rows.map((row) => ({
        id: String(row.id),
        task_id: String(row.task_id),
        title: String(row.title),
        completed: asBoolean(row.completed),
        position: asNumber(row.position),
        created_at: asNumber(row.created_at),
        updated_at: asNullableNumber(row.updated_at),
      })),
      comments: comments.rows.map((row) => ({
        id: String(row.id),
        task_id: asNullableString(row.task_id),
        whiteboard_id: asNullableString(row.whiteboard_id) ?? undefined,
        note_id: asNullableString(row.note_id) ?? undefined,
        author: String(row.author),
        author_id: asNullableString(row.author_id) ?? undefined,
        parent_id: asNullableString(row.parent_id) ?? undefined,
        body: String(row.body),
        deleted: asNumber(row.deleted) === 1 || undefined,
        edited: asBoolean(row.edited) || undefined,
        created_at: asNumber(row.created_at),
        updated_at: asNullableNumber(row.updated_at),
      })),
      whiteboards: whiteboards.rows.map((row) => {
        const boardId = String(row.board_id);
        return {
          id: boardId,
          board_id: boardId,
          scene: String(row.scene),
          updated_at: asNumber(row.updated_at),
        };
      }),
      notes: notes.rows.map((row) => {
        const boardId = String(row.board_id);
        return {
          id: boardId,
          board_id: boardId,
          document: String(row.document),
          format: String(row.format) === "markdown" ? "markdown" : "rich",
          markdown: asNullableString(row.markdown),
          updated_at: asNumber(row.updated_at),
        };
      }),
    },
  };
}

/**
 * Export inside a read transaction so concurrent writes can never produce a
 * torn document containing some tables from before and others after a commit.
 */
export async function exportWorkspace(
  client: Client,
  exportedAt = new Date(),
  app: { name: string; version: string } = { name: "masar", version: "unknown" },
): Promise<BackupFile> {
  const tx = await client.transaction("read");
  try {
    const backup = await exportWorkspaceFrom(tx, exportedAt, app);
    await tx.commit();
    return backup;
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
