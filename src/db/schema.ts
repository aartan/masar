import { sql } from "drizzle-orm";
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

/**
 * All timestamps are stored as Unix epoch milliseconds so they behave
 * consistently across local SQLite and remote Turso/libSQL.
 */
const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`);

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`);

/**
 * Authentication tables retained from the former hosted app. Auth, sessions,
 * and password hashing now live in the premium sync API (`masar-api`); the
 * desktop only ever inserts its implicit `local-user` row (see
 * `src/lib/server/desktop.ts`) and the mirror users created during sync.
 * Tables use plural names for compatibility with the original Drizzle adapter.
 */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
    uniqueIndex("accounts_provider_account_unique").on(table.providerId, table.accountId),
  ],
);

export const verifications = sqliteTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    /**
     * Nullable for migration-first deployments, mirroring boards.ownerId: a
     * rolling upgrade may create projects before the new code is everywhere,
     * and the legacy claim command assigns unscoped rows to their owner.
     */
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    description: text("description"),
    position: integer("position").notNull().default(0),
    /**
     * Archiving preserves all contents and makes them read-only; it is a
     * workspace-level flag, not a sync exclusion, so archived projects still
     * synchronise and never diverge between devices.
     */
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("projects_owner_position_idx").on(table.ownerId, table.position)],
);

/**
 * Optional folder used to organise spaces inside a project. Folders form a
 * tree: `parentId` is null for a top-level folder and otherwise points at
 * another folder in the same project. There is deliberately no depth limit.
 * Deleting a folder permanently deletes its descendant folders and the spaces
 * inside them, including their contents.
 */
export const folders = sqliteTable(
  "folders",
  {
    id: text("id").primaryKey(),
    /**
     * Nullable for the same migration-first reason as projects/boards. New
     * code always writes the owner; the legacy claim command reassigns rows.
     */
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentId: text("parent_id").references((): AnySQLiteColumn => folders.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("folders_project_parent_position_idx").on(
      table.projectId,
      table.parentId,
      table.position,
    ),
    index("folders_owner_parent_position_idx").on(table.ownerId, table.parentId, table.position),
  ],
);

export const boards = sqliteTable(
  "boards",
  {
    id: text("id").primaryKey(),
    /**
     * Nullable for migration-first deployments: the deployed app may insert
     * rows while new code rolls out. The app never reads unscoped boards; the
     * legacy claim command assigns them an owner.
     *
     * The UI calls a board a "space"; code, routes and the sync entity keep
     * "board" so existing databases and the sync protocol stay untouched.
     */
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /** Nullable for migration safety; the legacy claim backfills it. */
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    /**
     * Null is the project root. SET NULL is only a safety net: folder deletion
     * removes contained spaces explicitly so sync changes are queued.
     */
    folderId: text("folder_id").references(() => folders.id, {
      onDelete: "set null",
    }),
    /** Immutable after creation. Whiteboards and notes have no columns. */
    type: text("type").notNull().default("kanban"),
    name: text("name").notNull(),
    description: text("description"),
    /** When true the whiteboard restores its saved zoom and scroll on load. */
    rememberViewport: integer("remember_viewport", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("boards_position_idx").on(table.position),
    index("boards_owner_position_idx").on(table.ownerId, table.position),
    index("boards_project_position_idx").on(table.projectId, table.position),
    index("boards_folder_position_idx").on(table.folderId, table.position),
  ],
);

export const columns = sqliteTable(
  "columns",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    isDone: integer("is_done", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("columns_board_idx").on(table.boardId, table.position),
    uniqueIndex("columns_board_name_unique").on(table.boardId, table.name),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    /**
     * Public human-readable identifier (bare Crockford base32, e.g. `K7F291`;
     * serialized as `MAS-K7F291`). Nullable at the SQLite level: existing
     * databases are backfilled in `migrateDatabase` after the column is added,
     * and NULLs are what let the unique index exist while rows are pending.
     * The app layer always writes a code on insert. See
     * `spec/SPEC-task-identifiers.md`.
     */
    code: text("code"),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    columnId: text("column_id")
      .notNull()
      .references(() => columns.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    priority: text("priority").notNull().default("none"),
    complexity: text("complexity"),
    dueDate: text("due_date"),
    // Legacy free-text field kept for database compatibility. The app no
    // longer reads or writes it.
    assignee: text("assignee"),
    /**
     * Premium account id of the assignee. Deliberately not a foreign key:
     * assignment history must survive collaborator removal and account
     * deletion, and remote identities are not rows in the local `users` table.
     */
    assigneeId: text("assignee_id"),
    /**
     * Premium account id of the task owner (accountable person). Like
     * assigneeId this is deliberately not a foreign key: ownership history must
     * survive collaborator removal, account deletion, and cross-project moves.
     */
    ownerId: text("owner_id"),
    position: integer("position").notNull().default(0),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("tasks_code_unique").on(table.code),
    index("tasks_board_idx").on(table.boardId),
    index("tasks_column_position_idx").on(table.columnId, table.position),
    index("tasks_due_date_idx").on(table.dueDate),
    index("tasks_priority_idx").on(table.priority),
  ],
);

/**
 * Local-only draft for the New task dialog: one per space, captured while the
 * user types and promoted to a normal task when published. No sync triggers
 * are attached; drafts stay on this device and never appear as tasks.
 */
export const taskDrafts = sqliteTable(
  "task_drafts",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    columnId: text("column_id").references(() => columns.id, { onDelete: "set null" }),
    title: text("title").notNull().default(""),
    description: text("description"),
    priority: text("priority").notNull().default("none"),
    complexity: text("complexity"),
    dueDate: text("due_date"),
    /** JSON array of board label ids; stale ids are filtered on read. */
    labelIds: text("label_ids").notNull().default("[]"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("task_drafts_board_unique").on(table.boardId)],
);

export const labels = sqliteTable(
  "labels",
  {
    id: text("id").primaryKey(),
    /**
     * Nullable for the same migration-first reason as projects/boards. New
     * code always writes the owner; `getLocalUser()` claims unscoped rows and
     * the legacy claim command reassigns them. Ownership no longer flows
     * through the parent board so global labels can belong to a workspace.
     */
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /**
     * Label scope. `boardId` set → legacy board-scoped label (visible only on
     * that space). Otherwise `projectId` set → project label (visible across
     * every Kanban space in that project). Both null → global label (visible
     * everywhere). Existing board labels are migrated to project scope.
     */
    boardId: text("board_id").references(() => boards.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("slate"),
    createdAt: createdAt(),
    /** Nullable for databases created before sync support. */
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("labels_owner_idx").on(table.ownerId),
    index("labels_board_idx").on(table.boardId),
    index("labels_project_idx").on(table.projectId),
    uniqueIndex("labels_board_name_unique").on(table.boardId, table.name),
    uniqueIndex("labels_project_name_unique")
      .on(table.projectId, table.name)
      .where(sql`${table.boardId} is null and ${table.projectId} is not null`),
    uniqueIndex("labels_global_name_unique")
      .on(table.name)
      .where(sql`${table.boardId} is null and ${table.projectId} is null`),
  ],
);

export const taskLabels = sqliteTable(
  "task_labels",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    labelId: text("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.labelId] }),
    index("task_labels_label_idx").on(table.labelId),
  ],
);

/**
 * Finish-to-start task dependencies: `taskId` cannot begin until
 * `dependsOnTaskId` is completed. Blocked state is derived from this table
 * and never enforced, so edits stay local-first. Junction mirrors
 * `task_labels`: composite primary key, cascade on either task, no timestamps
 * (insert/delete-only sync, remote wins on conflict).
 */
export const taskDependencies = sqliteTable(
  "task_dependencies",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    dependsOnTaskId: text("depends_on_task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.dependsOnTaskId] }),
    index("task_dependencies_depends_on_idx").on(table.dependsOnTaskId),
  ],
);

export const subtasks = sqliteTable(
  "subtasks",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("subtasks_task_idx").on(table.taskId, table.position)],
);

/**
 * Premium stores an `/api/images/<imageId>` URL (bytes in R2); the free
 * workspace stores a data URL. Each row is its own `task_image` sync entity,
 * independent of the parent task.
 */
export const taskImages = sqliteTable(
  "task_images",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    name: text("name"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("task_images_task_position_idx").on(table.taskId, table.position)],
);

/** Kept out of `boards` so board-list reads stay small. */
export const whiteboards = sqliteTable("whiteboards", {
  boardId: text("board_id")
    .primaryKey()
    .references(() => boards.id, { onDelete: "cascade" }),
  scene: text("scene").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

/** Kept out of `boards` so board-list reads stay small. */
export const notes = sqliteTable("notes", {
  boardId: text("board_id")
    .primaryKey()
    .references(() => boards.id, { onDelete: "cascade" }),
  document: text("document").notNull().default("[]"),
  /**
   * In 'markdown' mode the source lives in `markdown`; `document` keeps the
   * last rich-text document and is never rewritten while in markdown mode.
   */
  format: text("format").notNull().default("rich"),
  markdown: text("markdown"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

/**
 * A discussion entry on a task, whiteboard or note. Comments target exactly
 * one parent kind. `authorId` carries the synced author account when known;
 * legacy rows keep the free-text `author` string with a null `authorId`.
 * `deleted` marks a soft-deleted parent whose replies are preserved; leaves
 * are deleted outright.
 */
export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    whiteboardId: text("whiteboard_id").references(() => whiteboards.boardId, {
      onDelete: "cascade",
    }),
    noteId: text("note_id").references(() => notes.boardId, { onDelete: "cascade" }),
    author: text("author").notNull().default("You"),
    authorId: text("author_id"),
    parentId: text("parent_id"),
    body: text("body").notNull(),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    edited: integer("edited", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("comments_task_idx").on(table.taskId, table.createdAt),
    index("comments_whiteboard_idx").on(table.whiteboardId, table.createdAt),
    index("comments_note_idx").on(table.noteId, table.createdAt),
    index("comments_parent_idx").on(table.parentId),
  ],
);

/**
 * Metadata for R2 images; bytes never enter SQLite. Local cleanup
 * bookkeeping only, so it has no sync triggers.
 */
export const images = sqliteTable(
  "images",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("general"),
    contentType: text("content_type").notNull().default("image/webp"),
    byteSize: integer("byte_size").notNull().default(0),
    width: integer("width").notNull().default(0),
    height: integer("height").notNull().default(0),
    thumbByteSize: integer("thumb_byte_size").notNull().default(0),
    thumbWidth: integer("thumb_width").notNull().default(0),
    thumbHeight: integer("thumb_height").notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [index("images_board_idx").on(table.boardId)],
);

/**
 * Local image bytes, kept from the moment an image enters a canvas so it
 * survives navigation and restarts before its R2 upload completes.
 * `remote_image_id` doubles as an upload ledger so saves never re-upload.
 * Rows are removed only once the remote copy has been displayed or the file
 * leaves the scene. Local-only, no sync triggers.
 */
export const imageCache = sqliteTable(
  "image_cache",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    fileId: text("file_id").notNull(),
    remoteImageId: text("remote_image_id"),
    contentType: text("content_type").notNull().default("image/png"),
    byteSize: integer("byte_size").notNull().default(0),
    bytes: blob("bytes", { mode: "buffer" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.fileId] }),
    index("image_cache_board_idx").on(table.boardId),
  ],
);

/**
 * Local-only synchronisation bookkeeping. The remote API never reads these
 * tables; they record the outbox and cursor needed to resume after an
 * interrupted connection.
 */
export const syncState = sqliteTable("sync_state", {
  id: integer("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  remoteUserId: text("remote_user_id"),
  lastRevision: integer("last_revision").notNull().default(0),
  lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
  bootstrapped: integer("bootstrapped", { mode: "boolean" }).notNull().default(false),
  /** Suppresses change triggers while remote changes are being applied. */
  applying: integer("applying", { mode: "boolean" }).notNull().default(false),
});

export const syncChanges = sqliteTable(
  "sync_changes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    data: text("data").notNull().default("{}"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * Server revision this snapshot was created against. Captured by a trigger
     * at enqueue time, never recomputed at push time, so a later pull or ack
     * cannot silently change the meaning of a local edit.
     */
    baseRevision: integer("base_revision"),
    createdAt: createdAt(),
  },
  (table) => [index("sync_changes_entity_idx").on(table.entityType, table.entityId)],
);

/**
 * The server revision of the last state each entity was seen at — recorded
 * when a pulled change is applied. A push states this as its `baseRevision` so
 * the server can prove the edit was sequential (`base === existing.revision`)
 * rather than concurrent, without ever comparing client clocks. Rows only
 * exist for entities that have round-tripped through the cloud; a brand-new
 * local entity has no row and pushes with a null base (which the server treats
 * as a creation). Local-only workspaces never populate this table.
 */
export const syncEntityRevisions = sqliteTable(
  "sync_entity_revisions",
  {
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    revision: integer("revision").notNull(),
  },
  (table) => [primaryKey({ columns: [table.entityType, table.entityId] })],
);

/**
 * A rejected push whose local and cloud snapshots are waiting for the user to
 * choose which version to keep. The row lives locally so conflicts remain
 * visible offline and pull can leave the entity untouched until resolution.
 */
export const syncConflicts = sqliteTable(
  "sync_conflicts",
  {
    id: text("id").primaryKey(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    localData: text("local_data").notNull().default("{}"),
    localDeleted: integer("local_deleted", { mode: "boolean" }).notNull().default(false),
    localUpdatedAt: integer("local_updated_at", { mode: "timestamp_ms" }).notNull(),
    cloudData: text("cloud_data").notNull().default("{}"),
    cloudDeleted: integer("cloud_deleted", { mode: "boolean" }).notNull().default(false),
    cloudUpdatedAt: integer("cloud_updated_at", { mode: "timestamp_ms" }).notNull(),
    winningRevision: integer("winning_revision").notNull(),
    projectId: text("project_id"),
    projectName: text("project_name"),
    boardId: text("board_id"),
    boardName: text("board_name"),
    entityLabel: text("entity_label"),
    createdAt: createdAt(),
  },
  (table) => [index("sync_conflicts_entity_idx").on(table.entityType, table.entityId)],
);

/** Per-installation facts (e.g. sample seeded). Never synced. */
export const workspaceMeta = sqliteTable("workspace_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  createdAt: createdAt(),
});

/**
 * Account-scoped notification state. Rows are monotonic additions (`read`,
 * `dismissed`, `invite_dismissed`); `pending` marks changes the cloud has not
 * yet confirmed. Pending rows are cleared only after a successful state
 * acknowledgement, while acknowledged rows remain as the local monotonic
 * overlay that prevents stale retrieval responses from reverting state.
 * Never synced through the workspace outbox.
 */
export const notificationStates = sqliteTable(
  "notification_states",
  {
    accountId: text("account_id").notNull(),
    kind: text("kind").notNull(),
    targetId: text("target_id").notNull(),
    pending: integer("pending", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.kind, table.targetId] }),
    index("notification_states_pending_idx").on(table.accountId, table.pending),
  ],
);

/**
 * Local cache of a shared project's members (roles and display identities),
 * refreshed from the premium API. Server-authoritative; this copy exists so
 * gating and badges work offline. Never synced.
 */
export const projectMemberships = sqliteTable(
  "project_memberships",
  {
    projectId: text("project_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").notNull(),
    name: text("name").notNull().default(""),
    email: text("email").notNull().default(""),
    joinedAt: integer("joined_at", { mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.userId] })],
);

/**
 * Local-only display metadata for project identities, including people who
 * have left. Active membership is always derived from `project_memberships`;
 * this table only preserves the name needed to render historical assignees.
 * Deleted accounts keep an id-only tombstone so no profile data survives the
 * server's authoritative deletion signal. Never synced.
 */
export const projectUserProfiles = sqliteTable(
  "project_user_profiles",
  {
    projectId: text("project_id").notNull(),
    userId: text("user_id").notNull(),
    name: text("name"),
    /** Server-supplied profile image URL; future uploads populate this. */
    imageUrl: text("image_url"),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.userId] })],
);

/** Pending invitations addressed to the current workspace user. Never synced. */
export const projectInvites = sqliteTable("project_invites", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  projectName: text("project_name").notNull().default(""),
  email: text("email").notNull().default(""),
  role: text("role").notNull(),
  inviterName: text("inviter_name").notNull().default(""),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
});

/**
 * Display metadata for shared projects whose entities have not replicated
 * into the local workspace yet. Captured from the invitation at acceptance
 * (the invite row is deleted afterwards) so the sidebar can show pending
 * shared projects immediately, marked as synchronising. Never synced.
 */
export const sharedProjects = sqliteTable("shared_projects", {
  projectId: text("project_id").primaryKey(),
  name: text("name").notNull().default(""),
  createdAt: createdAt(),
});

/**
 * Billing tables from the retired hosted app, kept so existing SQLite files
 * are untouched. Nothing reads or writes them.
 */
export const billingCustomers = sqliteTable(
  "billing_customers",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeCustomerId: text("stripe_customer_id").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("billing_customers_stripe_customer_idx").on(table.stripeCustomerId)],
);

export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    stripePriceId: text("stripe_price_id"),
    status: text("status").notNull(),
    planName: text("plan_name"),
    currency: text("currency"),
    amount: integer("amount"),
    interval: text("interval"),
    currentPeriodEnd: integer("current_period_end", {
      mode: "timestamp_ms",
    }),
    trialStart: integer("trial_start", { mode: "timestamp_ms" }),
    trialEnd: integer("trial_end", { mode: "timestamp_ms" }),
    cancelAtPeriodEnd: integer("cancel_at_period_end", { mode: "boolean" })
      .notNull()
      .default(false),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
    stripeCreatedAt: integer("stripe_created_at", { mode: "timestamp_ms" }),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("subscriptions_user_idx").on(table.userId),
    index("subscriptions_customer_idx").on(table.stripeCustomerId),
  ],
);

export const pendingSignups = sqliteTable(
  "pending_signups",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    /** Deleted as soon as the account is provisioned or abandoned by cleanup. */
    passwordHash: text("password_hash"),
    demoContent: integer("demo_content", { mode: "boolean" }).notNull().default(false),
    stripeCustomerId: text("stripe_customer_id"),
    checkoutSessionId: text("checkout_session_id"),
    status: text("status").notNull().default("pending"),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("pending_signups_stripe_customer_idx").on(table.stripeCustomerId),
    index("pending_signups_status_idx").on(table.status),
  ],
);

export const stripeWebhookEvents = sqliteTable("stripe_webhook_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  createdAt: createdAt(),
});

export type ProjectRow = typeof projects.$inferSelect;
export type FolderRow = typeof folders.$inferSelect;
export type BoardRow = typeof boards.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type TaskDraftRow = typeof taskDrafts.$inferSelect;
export type TaskDependencyRow = typeof taskDependencies.$inferSelect;
export type LabelRow = typeof labels.$inferSelect;
