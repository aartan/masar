import { z } from "zod";

/**
 * The single-file workspace backup format. A backup is a versioned JSON
 * document containing every workspace table with original ids, relationships
 * and epoch-millisecond timestamps preserved. It is portable across app
 * versions and devices, and is the same document that the Premium Sync API
 * accepts for a cloud workspace restore.
 */

export const BACKUP_FORMAT = "masar-backup";
export const BACKUP_VERSION = 1;

/** Exact, case-sensitive phrase required before an import can be confirmed. */
export const IMPORT_CONFIRMATION_PHRASE = "IMPORT";

/**
 * Largest accepted backup file. Backups embed free-workspace images as data
 * URLs, so they can be considerably larger than ordinary API bodies. Shared by
 * the local API route and the desktop main process (which reads the file).
 */
export const DEFAULT_MAX_BACKUP_BYTES = 256 * 1024 * 1024;

export function maxBackupBytes(): number {
  const value = Number(process.env.MASAR_MAX_BACKUP_BYTES ?? DEFAULT_MAX_BACKUP_BYTES);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_MAX_BACKUP_BYTES;
}

/** Largest accepted number of rows across every workspace table. */
export const DEFAULT_MAX_BACKUP_ENTITIES = 50_000;

export function maxBackupEntities(): number {
  const value = Number(process.env.MASAR_MAX_BACKUP_ENTITIES ?? DEFAULT_MAX_BACKUP_ENTITIES);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_MAX_BACKUP_ENTITIES;
}

/** All timestamps are Unix epoch milliseconds, matching the local database. */
const timestampMs = z.number().int().nonnegative();
const nullableTimestamp = timestampMs.nullable();

const projectSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(80),
  description: z.string().max(400).nullable(),
  position: z.number().int(),
  archived: z.boolean(),
  archived_at: nullableTimestamp,
  created_at: timestampMs,
  updated_at: timestampMs,
});

const folderSchema = z.object({
  id: z.string().min(1).max(120),
  project_id: z.string().min(1).max(120),
  parent_id: z.string().min(1).max(120).nullable(),
  name: z.string().min(1).max(80),
  position: z.number().int(),
  created_at: timestampMs,
  updated_at: timestampMs,
});

const boardSchema = z.object({
  id: z.string().min(1).max(120),
  project_id: z.string().min(1).max(120).nullable(),
  folder_id: z.string().min(1).max(120).nullable(),
  type: z.enum(["kanban", "whiteboard", "note"]),
  name: z.string().min(1).max(80),
  description: z.string().max(400).nullable(),
  remember_viewport: z.boolean().optional(),
  position: z.number().int(),
  created_at: timestampMs,
  updated_at: timestampMs,
});

const columnSchema = z.object({
  id: z.string().min(1).max(120),
  board_id: z.string().min(1).max(120),
  name: z.string().min(1).max(60),
  position: z.number().int(),
  is_done: z.boolean(),
  created_at: timestampMs,
  updated_at: timestampMs,
});

const labelSchema = z.object({
  id: z.string().min(1).max(120),
  owner_id: z.string().min(1).max(120).nullable().optional(),
  board_id: z.string().min(1).max(120).nullable(),
  project_id: z.string().min(1).max(120).nullable().optional(),
  name: z.string().min(1).max(40),
  color: z.string().min(1).max(40),
  created_at: timestampMs,
  updated_at: nullableTimestamp,
});

const taskSchema = z.object({
  id: z.string().min(1).max(120),
  /** Public task identifier (bare code); optional for pre-feature backups. */
  code: z.string().min(1).max(64).nullable().optional(),
  board_id: z.string().min(1).max(120),
  column_id: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  description: z.string().max(10_000).nullable(),
  priority: z.string().min(1).max(20),
  complexity: z.enum(["XS", "S", "M", "L", "XL"]).nullable(),
  due_date: z.string().max(20).nullable(),
  assignee: z.string().max(80).nullable(),
  /** Historical assignee account id; absent from pre-feature backups. */
  assignee_id: z.string().min(1).max(120).nullable().optional(),
  /** Historical owner account id; absent from pre-ownership backups. */
  owner_id: z.string().min(1).max(120).nullable().optional(),
  position: z.number().int(),
  completed_at: nullableTimestamp,
  created_at: timestampMs,
  updated_at: timestampMs,
});

const taskImageSchema = z.object({
  id: z.string().min(1).max(120),
  task_id: z.string().min(1).max(120),
  url: z.string().min(1).max(3_000_000),
  name: z.string().max(255).nullable(),
  position: z.number().int(),
  created_at: timestampMs,
  updated_at: timestampMs,
});

const taskLabelSchema = z.object({
  task_id: z.string().min(1).max(120),
  label_id: z.string().min(1).max(120),
});

const taskDependencySchema = z.object({
  task_id: z.string().min(1).max(120),
  depends_on_task_id: z.string().min(1).max(120),
});

const subtaskSchema = z.object({
  id: z.string().min(1).max(120),
  task_id: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  completed: z.boolean(),
  position: z.number().int(),
  created_at: timestampMs,
  updated_at: nullableTimestamp,
});

const commentSchema = z
  .object({
    id: z.string().min(1).max(120),
    task_id: z.string().min(1).max(120).nullable(),
    whiteboard_id: z.string().min(1).max(120).nullable().optional(),
    note_id: z.string().min(1).max(120).nullable().optional(),
    author: z.string().min(1).max(80),
    author_id: z.string().min(1).max(120).nullable().optional(),
    parent_id: z.string().min(1).max(120).nullable().optional(),
    body: z.string().min(1).max(2_000),
    deleted: z.boolean().optional(),
    edited: z.boolean().optional(),
    created_at: timestampMs,
    updated_at: nullableTimestamp,
  })
  .refine(
    (value) =>
      [value.task_id, value.whiteboard_id ?? null, value.note_id ?? null].filter(
        (target) => target !== null,
      ).length === 1,
    { message: "Comment must target exactly one of task, whiteboard or note" },
  );

const whiteboardSchema = z.object({
  id: z.string().min(1).max(120),
  board_id: z.string().min(1).max(120),
  scene: z.string(),
  updated_at: timestampMs,
});

const noteSchema = z.object({
  id: z.string().min(1).max(120),
  board_id: z.string().min(1).max(120),
  document: z.string(),
  format: z.enum(["rich", "markdown"]),
  markdown: z
    .string()
    .max(2 * 1024 * 1024)
    .nullable(),
  updated_at: timestampMs,
});

export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  exportedAt: z.string().datetime({ offset: true }),
  app: z
    .object({
      name: z.string().max(80).optional(),
      version: z.string().max(40).optional(),
    })
    .optional(),
  workspace: z.object({
    projects: z.array(projectSchema),
    folders: z.array(folderSchema),
    boards: z.array(boardSchema),
    columns: z.array(columnSchema),
    labels: z.array(labelSchema),
    tasks: z.array(taskSchema),
    task_labels: z.array(taskLabelSchema),
    task_dependencies: z.array(taskDependencySchema).default([]),
    subtasks: z.array(subtaskSchema),
    comments: z.array(commentSchema),
    task_images: z.array(taskImageSchema),
    whiteboards: z.array(whiteboardSchema),
    notes: z.array(noteSchema),
  }),
});

export type BackupFile = z.infer<typeof backupSchema>;
export type BackupWorkspace = BackupFile["workspace"];
export type BackupProject = BackupFile["workspace"]["projects"][number];
export type BackupFolder = BackupFile["workspace"]["folders"][number];
export type BackupBoard = BackupFile["workspace"]["boards"][number];

export class BackupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupValidationError";
  }
}

export interface BackupSummary {
  projects: number;
  folders: number;
  boards: number;
  columns: number;
  labels: number;
  tasks: number;
  taskLabels: number;
  taskDependencies: number;
  subtasks: number;
  comments: number;
  taskImages: number;
  whiteboards: number;
  notes: number;
}

export function emptySummary(): BackupSummary {
  return {
    projects: 0,
    folders: 0,
    boards: 0,
    columns: 0,
    labels: 0,
    tasks: 0,
    taskLabels: 0,
    taskDependencies: 0,
    subtasks: 0,
    comments: 0,
    taskImages: 0,
    whiteboards: 0,
    notes: 0,
  };
}

export function summarizeBackup(backup: BackupFile): BackupSummary {
  const workspace = backup.workspace;
  return {
    projects: workspace.projects.length,
    folders: workspace.folders.length,
    boards: workspace.boards.length,
    columns: workspace.columns.length,
    labels: workspace.labels.length,
    tasks: workspace.tasks.length,
    taskLabels: workspace.task_labels.length,
    taskDependencies: workspace.task_dependencies.length,
    subtasks: workspace.subtasks.length,
    comments: workspace.comments.length,
    taskImages: workspace.task_images.length,
    whiteboards: workspace.whiteboards.length,
    notes: workspace.notes.length,
  };
}

/** Total number of rows across every workspace table. */
export function countBackupEntities(backup: BackupFile): number {
  return Object.values(backup.workspace).reduce((total, rows) => total + rows.length, 0);
}

/**
 * Reject backups that exceed the configured entity budget. Enforced both when
 * the desktop inspects a file and when the local API restores it.
 */
export function assertBackupLimits(backup: BackupFile): void {
  const limit = maxBackupEntities();
  const count = countBackupEntities(backup);
  if (count > limit) {
    throw new BackupValidationError(
      `The backup contains too many items (${count}; the limit is ${limit}).`,
    );
  }
}

/**
 * Stable JSON representation used for fingerprints and deep comparisons. Keys
 * are sorted recursively so PostgreSQL JSONB key reordering and SQLite row
 * reconstruction compare equal.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`)
    .join(",")}}`;
}

/**
 * Canonical form of a workspace where table rows are sorted independently of
 * import/export ordering. Used to verify a restored workspace matches the
 * backup it came from.
 */
export function canonicalWorkspace(workspace: BackupWorkspace): BackupWorkspace {
  const result: Record<string, unknown[]> = {};
  for (const [table, rows] of Object.entries(workspace)) {
    result[table] = [...(rows as Array<Record<string, unknown>>)].sort((left, right) => {
      const a = canonicalJson(left);
      const b = canonicalJson(right);
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }
  return result as unknown as BackupWorkspace;
}

export function canonicalWorkspaceJson(workspace: BackupWorkspace): string {
  return canonicalJson(canonicalWorkspace(workspace));
}

export function workspacesEqual(left: BackupWorkspace, right: BackupWorkspace): boolean {
  return canonicalWorkspaceJson(left) === canonicalWorkspaceJson(right);
}

/**
 * Reject ids that appear more than once inside one table. A duplicate id in a
 * backup is corruption: the restore would silently collapse two rows.
 */
function assertUniqueIds(label: string, rows: Array<{ id: string }>): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new BackupValidationError(`The backup contains a duplicate ${label} id: ${row.id}`);
    }
    seen.add(row.id);
  }
}

/**
 * Cross-table integrity checks beyond the row-level schema: duplicate ids and
 * dangling references. Exported separately so the restore route can run them
 * on an already schema-validated document without re-parsing every row.
 */
export function assertBackupIntegrity(backup: BackupFile): void {
  const workspace = backup.workspace;
  assertUniqueIds("project", workspace.projects);
  assertUniqueIds("folder", workspace.folders);
  assertUniqueIds("board", workspace.boards);
  assertUniqueIds("column", workspace.columns);
  assertUniqueIds("label", workspace.labels);
  assertUniqueIds("task", workspace.tasks);
  assertUniqueIds("subtask", workspace.subtasks);
  assertUniqueIds("comment", workspace.comments);
  assertUniqueIds("task image", workspace.task_images);
  assertUniqueIds("whiteboard", workspace.whiteboards);
  assertUniqueIds("note", workspace.notes);

  const taskLabelKeys = new Set<string>();
  for (const row of workspace.task_labels) {
    const key = `${row.task_id}\u0000${row.label_id}`;
    if (taskLabelKeys.has(key)) {
      throw new BackupValidationError(
        `The backup contains a duplicate task label for task ${row.task_id} and label ${row.label_id}.`,
      );
    }
    taskLabelKeys.add(key);
  }

  const taskDependencyKeys = new Set<string>();
  for (const row of workspace.task_dependencies) {
    const key = `${row.task_id}\u0000${row.depends_on_task_id}`;
    if (taskDependencyKeys.has(key)) {
      throw new BackupValidationError(
        `The backup contains a duplicate dependency of task ${row.task_id} on task ${row.depends_on_task_id}.`,
      );
    }
    taskDependencyKeys.add(key);
  }

  assertReferences(workspace);
}

/**
 * Validate that every relationship inside the backup points at something that
 * exists in the same backup, so a corrupt file fails before any data is
 * touched instead of mid-restore.
 */
function assertReferences(workspace: BackupWorkspace): void {
  const projects = new Set(workspace.projects.map((row) => row.id));
  const folders = new Set(workspace.folders.map((row) => row.id));
  const boards = new Set(workspace.boards.map((row) => row.id));
  const columns = new Set(workspace.columns.map((row) => row.id));
  const tasks = new Set(workspace.tasks.map((row) => row.id));
  const labels = new Set(workspace.labels.map((row) => row.id));

  for (const row of workspace.folders) {
    if (!projects.has(row.project_id)) {
      throw new BackupValidationError(
        `The backup is missing project ${row.project_id} referenced by folder ${row.id}.`,
      );
    }
    if (row.parent_id !== null && !folders.has(row.parent_id)) {
      throw new BackupValidationError(
        `The backup is missing parent folder ${row.parent_id} referenced by folder ${row.id}.`,
      );
    }
  }
  // Folder nesting must be a rooted tree. A cycle would otherwise fail late
  // during insertion with an opaque foreign-key error.
  const foldersById = new Map(workspace.folders.map((row) => [row.id, row]));
  for (const row of workspace.folders) {
    const visited = new Set<string>([row.id]);
    let parentId = row.parent_id;
    while (parentId !== null) {
      if (visited.has(parentId)) {
        throw new BackupValidationError(
          `The backup contains a folder cycle involving folder ${row.id}.`,
        );
      }
      visited.add(parentId);
      parentId = foldersById.get(parentId)?.parent_id ?? null;
    }
  }
  for (const row of workspace.boards) {
    if (row.project_id !== null && !projects.has(row.project_id)) {
      throw new BackupValidationError(
        `The backup is missing project ${row.project_id} referenced by board ${row.id}.`,
      );
    }
    if (row.folder_id !== null && !folders.has(row.folder_id)) {
      throw new BackupValidationError(
        `The backup is missing folder ${row.folder_id} referenced by board ${row.id}.`,
      );
    }
  }
  for (const row of workspace.columns) {
    if (!boards.has(row.board_id)) {
      throw new BackupValidationError(
        `The backup is missing board ${row.board_id} referenced by column ${row.id}.`,
      );
    }
  }
  for (const row of workspace.labels) {
    if (row.board_id !== null && !boards.has(row.board_id)) {
      throw new BackupValidationError(
        `The backup is missing board ${row.board_id} referenced by label ${row.id}.`,
      );
    }
    const projectId = row.project_id ?? null;
    if (row.board_id === null && projectId !== null && !projects.has(projectId)) {
      throw new BackupValidationError(
        `The backup is missing project ${projectId} referenced by label ${row.id}.`,
      );
    }
  }
  for (const row of workspace.tasks) {
    if (!boards.has(row.board_id)) {
      throw new BackupValidationError(
        `The backup is missing board ${row.board_id} referenced by task ${row.id}.`,
      );
    }
    if (!columns.has(row.column_id)) {
      throw new BackupValidationError(
        `The backup is missing column ${row.column_id} referenced by task ${row.id}.`,
      );
    }
  }
  for (const row of workspace.task_labels) {
    if (!tasks.has(row.task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.task_id} referenced by a task label.`,
      );
    }
    if (!labels.has(row.label_id)) {
      throw new BackupValidationError(
        `The backup is missing label ${row.label_id} referenced by a task label.`,
      );
    }
  }
  for (const row of workspace.task_dependencies) {
    if (!tasks.has(row.task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.task_id} referenced by a task dependency.`,
      );
    }
    if (!tasks.has(row.depends_on_task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.depends_on_task_id} referenced by a task dependency.`,
      );
    }
    if (row.task_id === row.depends_on_task_id) {
      throw new BackupValidationError(
        `The backup contains a task depending on itself (${row.task_id}).`,
      );
    }
  }
  for (const row of workspace.subtasks) {
    if (!tasks.has(row.task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.task_id} referenced by subtask ${row.id}.`,
      );
    }
  }
  for (const row of workspace.comments) {
    if (row.task_id && !tasks.has(row.task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.task_id} referenced by comment ${row.id}.`,
      );
    }
    if (row.whiteboard_id && !boards.has(row.whiteboard_id)) {
      throw new BackupValidationError(
        `The backup is missing whiteboard ${row.whiteboard_id} referenced by comment ${row.id}.`,
      );
    }
    if (row.note_id && !boards.has(row.note_id)) {
      throw new BackupValidationError(
        `The backup is missing note ${row.note_id} referenced by comment ${row.id}.`,
      );
    }
  }
  for (const row of workspace.task_images) {
    if (!tasks.has(row.task_id)) {
      throw new BackupValidationError(
        `The backup is missing task ${row.task_id} referenced by task image ${row.id}.`,
      );
    }
  }
  for (const row of workspace.whiteboards) {
    if (row.board_id !== row.id || !boards.has(row.board_id)) {
      throw new BackupValidationError(
        `The backup is missing board ${row.board_id} referenced by whiteboard ${row.id}.`,
      );
    }
  }
  for (const row of workspace.notes) {
    if (row.board_id !== row.id || !boards.has(row.board_id)) {
      throw new BackupValidationError(
        `The backup is missing board ${row.board_id} referenced by note ${row.id}.`,
      );
    }
  }
}

/**
 * Parse and validate an untrusted backup document. Throws
 * `BackupValidationError` (or a Zod error with issue details) on the first
 * problem found; never mutates anything.
 */
export function parseBackup(input: unknown): BackupFile {
  const result = backupSchema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "backup";
    throw new BackupValidationError(
      `Invalid backup (${path}): ${issue?.message ?? "check the file"}`,
    );
  }
  const backup = result.data;
  assertBackupLimits(backup);
  assertBackupIntegrity(backup);
  return backup;
}

export function isImportConfirmed(value: string): boolean {
  return value === IMPORT_CONFIRMATION_PHRASE;
}
