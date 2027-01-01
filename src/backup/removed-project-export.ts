import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Transaction } from "@libsql/client";

const TABLE_LISTS = {
  projects: "projects",
  folders: "folders",
  boards: "boards",
  columns: "columns",
  labels: "labels",
  tasks: "tasks",
  task_labels: "task_labels",
  task_dependencies: "task_dependencies",
  subtasks: "subtasks",
  comments: "comments",
  task_images: "task_images",
  whiteboards: "whiteboards",
  notes: "notes",
} as const;

type TableName = keyof typeof TABLE_LISTS;

/** Rows for one table of a project, ordered for a stable export. */
const PROJECT_SCOPED_SELECTS: Record<TableName, string> = {
  projects: `select id, name, description, position, archived, archived_at, created_at, updated_at
             from projects where id = ?`,
  folders: `select id, project_id, parent_id, name, position, created_at, updated_at
            from folders where project_id = ?`,
  boards: `select b.id, b.name, b.description, b.position, b.type, b.project_id, b.folder_id, b.remember_viewport, b.created_at, b.updated_at
           from boards b
           where b.project_id = ?
              or b.folder_id in (select id from folders where project_id = ?)`,
  columns: `select c.id, c.board_id, c.name, c.position, c.is_done, c.created_at, c.updated_at
            from columns c
            join boards b on b.id = c.board_id
            where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  labels: `select l.id, l.board_id, l.project_id, l.name, l.color, l.created_at, l.updated_at
           from labels l
           where l.project_id = ?
              or l.board_id in (
                select b.id from boards b
                where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)
              )`,
  tasks: `select t.id, t.code, t.board_id, t.column_id, t.title, t.description, t.priority, t.complexity,
                 t.due_date, t.assignee, t.assignee_id, t.owner_id, t.position, t.completed_at, t.created_at, t.updated_at
          from tasks t
          join boards b on b.id = t.board_id
          where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  task_labels: `select tl.task_id, tl.label_id
                from task_labels tl
                join tasks t on t.id = tl.task_id
                join boards b on b.id = t.board_id
                where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  task_dependencies: `select td.task_id, td.depends_on_task_id
                      from task_dependencies td
                      join tasks t on t.id = td.task_id
                      join boards b on b.id = t.board_id
                      where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  subtasks: `select s.id, s.task_id, s.title, s.completed, s.position, s.created_at, s.updated_at
             from subtasks s
             join tasks t on t.id = s.task_id
             join boards b on b.id = t.board_id
             where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  comments: `select c.id, c.task_id, c.whiteboard_id, c.note_id, c.author, c.author_id, c.parent_id,
                    c.body, c.deleted, c.edited, c.created_at, c.updated_at
             from comments c
             where c.task_id in (
                     select t.id from tasks t
                     join boards b on b.id = t.board_id
                     where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)
                   )
                or c.whiteboard_id in (
                     select b.id from boards b
                     where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)
                   )
                or c.note_id in (
                     select b.id from boards b
                     where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)
                   )`,
  task_images: `select i.id, i.task_id, i.url, i.name, i.position, i.created_at, i.updated_at
                from task_images i
                join tasks t on t.id = i.task_id
                join boards b on b.id = t.board_id
                where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  whiteboards: `select w.board_id, w.scene, w.updated_at
                from whiteboards w
                join boards b on b.id = w.board_id
                where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
  notes: `select n.board_id, n.document, n.format, n.markdown, n.updated_at
          from notes n
          join boards b on b.id = n.board_id
          where b.project_id = ? or b.folder_id in (select id from folders where project_id = ?)`,
};

function removedProjectsDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.MASAR_BACKUP_DIR?.trim();
  return base ? join(base, "removed-projects") : join(process.cwd(), "data", "removed-projects");
}

function safeName(value: string): string {
  return (
    value
      .replace(/[^a-z0-9-_]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "project"
  );
}

function fileBaseName(projectId: string, name: string): string {
  return `${safeName(name)}-${projectId.slice(0, 8)}`;
}

function toPlain(value: unknown): unknown {
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (typeof value === "bigint") return Number(value);
  return value;
}

/** The sync entity ids (as the outbox keys them) for a captured table. */
function outboxIds(table: TableName, rows: Array<Record<string, unknown>>): string[] {
  switch (table) {
    case "task_labels":
      return rows.map((row) => `${String(row.task_id)}:${String(row.label_id)}`);
    case "task_dependencies":
      return rows.map((row) => `${String(row.task_id)}:${String(row.depends_on_task_id)}`);
    case "whiteboards":
    case "notes":
      return rows.map((row) => String(row.board_id));
    default:
      return rows.map((row) => String(row.id));
  }
}

/**
 * Export one project (including any pending, never-synced edits still queued
 * in the outbox) into a local `masar-backup` v1 envelope before the project
 * is removed from the workspace. Revocation must never silently discard
 * unsynchronised work: the file can be restored into a private project.
 */
export async function exportRemovedProject(
  client: Transaction,
  projectId: string,
  projectName: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ filePath: string; pendingChanges: number }> {
  const workspace: Record<string, unknown[]> = {};
  const entityIds = new Set<string>([projectId]);

  for (const table of Object.keys(TABLE_LISTS) as TableName[]) {
    const result = await client.execute({
      sql: PROJECT_SCOPED_SELECTS[table],
      args: [projectId, projectId],
    });
    const rows = result.rows.map((row) => {
      const record: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (value === undefined) continue;
        record[key] = toPlain(value);
      }
      return record;
    });
    workspace[TABLE_LISTS[table]] = rows;
    for (const id of outboxIds(table, rows)) entityIds.add(id);
  }

  // Count the pending outbox rows for these entities before they are purged.
  const ids = [...entityIds];
  const placeholders = ids.map(() => "?").join(", ");
  const pendingResult = await client.execute({
    sql: `select count(*) as n from sync_changes where entity_id in (${placeholders})`,
    args: ids,
  });
  const pendingChanges = Number(pendingResult.rows[0]?.n ?? 0);

  const envelope = {
    format: "masar-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    app: { name: "masar", version: "removed-project" },
    workspace,
  };

  const directory = removedProjectsDirectory(env);
  mkdirSync(directory, { recursive: true });
  const filePath = join(directory, `${fileBaseName(projectId, projectName)}.masar-removed.json`);
  writeFileSync(filePath, JSON.stringify(envelope, null, 2));

  // The unsyncable edits are preserved in the export; the outbox rows must not
  // be pushed (the server would reject them after revocation).
  await client.execute({
    sql: `delete from sync_changes where entity_id in (${placeholders})`,
    args: ids,
  });

  return { filePath, pendingChanges };
}
