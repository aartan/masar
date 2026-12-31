import { randomUUID } from "node:crypto";
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type Client } from "@libsql/client";
import { count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppDatabase } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import * as schema from "@/db/schema";
import {
  boards,
  columns,
  comments,
  labels,
  projects,
  subtasks,
  taskLabels,
  tasks,
  users,
} from "@/db/schema";
import { LEGACY_WORKSPACE_ID, claimLegacyWorkspace } from "@/lib/server/legacy-workspace";
import { createTestUser } from "./helpers/test-db";

const SOURCE_MIGRATIONS = join(process.cwd(), "drizzle");

interface MigrationFixture {
  client: Client;
  db: AppDatabase;
  migrationsFolder: string;
  close: () => void;
}

let fixture: MigrationFixture;

/**
 * Builds a migration tree containing only the pre-auth migration, so the test
 * can reproduce a database that is still running the old single-user app.
 */
function writeLegacyMigrationTree(target: string): void {
  mkdirSync(join(target, "meta"), { recursive: true });
  copyFileSync(
    join(SOURCE_MIGRATIONS, "0000_petite_toxin.sql"),
    join(target, "0000_petite_toxin.sql"),
  );

  const journal = JSON.parse(
    readFileSync(join(SOURCE_MIGRATIONS, "meta", "_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.filter((entry) => entry.tag.startsWith("0000_"));
  writeFileSync(join(target, "meta", "_journal.json"), JSON.stringify(journal, null, 2));
}

async function insertLegacyRows(client: Client): Promise<void> {
  const timestamp = 1_700_000_000_000;

  await client.batch(
    [
      `INSERT INTO boards (id, name, description, color, position, created_at, updated_at) VALUES
        ('legacy-board-1', 'Legacy launch', 'Old single-user board', 'sage', 0, ${timestamp}, ${timestamp}),
        ('legacy-board-2', 'Legacy website', 'Second old board', 'sky', 1, ${timestamp}, ${timestamp})`,
      `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
        ('legacy-column-1', 'legacy-board-1', 'Backlog', 0, 0, ${timestamp}, ${timestamp}),
        ('legacy-column-2', 'legacy-board-1', 'Done', 1, 1, ${timestamp}, ${timestamp}),
        ('legacy-column-3', 'legacy-board-2', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
      `INSERT INTO tasks (id, board_id, column_id, title, description, priority, due_date, assignee, position, completed_at, created_at, updated_at) VALUES
        ('legacy-task-1', 'legacy-board-1', 'legacy-column-1', 'Keep every task', 'Legacy description', 'high', '2026-01-01', 'Ada', 0, NULL, ${timestamp}, ${timestamp}),
        ('legacy-task-2', 'legacy-board-1', 'legacy-column-2', 'Keep completed work', NULL, 'none', NULL, NULL, 0, ${timestamp}, ${timestamp}, ${timestamp}),
        ('legacy-task-3', 'legacy-board-2', 'legacy-column-3', 'Keep second board', NULL, 'low', NULL, NULL, 0, NULL, ${timestamp}, ${timestamp})`,
      `INSERT INTO labels (id, board_id, name, color, created_at) VALUES
        ('legacy-label-1', 'legacy-board-1', 'Design', 'violet', ${timestamp}),
        ('legacy-label-2', 'legacy-board-1', 'Bug', 'rose', ${timestamp})`,
      `INSERT INTO task_labels (task_id, label_id) VALUES
        ('legacy-task-1', 'legacy-label-1'),
        ('legacy-task-1', 'legacy-label-2'),
        ('legacy-task-2', 'legacy-label-1')`,
      `INSERT INTO subtasks (id, task_id, title, completed, position, created_at) VALUES
        ('legacy-subtask-1', 'legacy-task-1', 'First child', 1, 0, ${timestamp}),
        ('legacy-subtask-2', 'legacy-task-1', 'Second child', 0, 1, ${timestamp})`,
      `INSERT INTO comments (id, task_id, author, body, created_at) VALUES
        ('legacy-comment-1', 'legacy-task-2', 'Ada', 'Old comment', ${timestamp})`,
    ],
    "write",
  );
}

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "masar-migration-"));
  const client = createClient({ url: `file:${join(directory, "legacy.db")}` });
  const db = drizzle(client, { schema });
  const migrationsFolder = join(directory, "drizzle");

  writeLegacyMigrationTree(migrationsFolder);
  await migrate(db, { migrationsFolder });
  await insertLegacyRows(client);

  fixture = {
    client,
    db,
    migrationsFolder,
    close() {
      client.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
});

afterEach(() => {
  fixture.close();
});

async function migrateToLatest(): Promise<void> {
  cpSync(SOURCE_MIGRATIONS, fixture.migrationsFolder, {
    recursive: true,
    force: true,
  });
  await migrateDatabase(fixture.client, fixture.migrationsFolder);

  // The previous deployment is still running during the rollout. It inserts a
  // board without owner_id/project_id/type and this must keep succeeding after
  // the migration.
  await fixture.client.execute({
    sql: `INSERT INTO boards (id, name, description, position, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO NOTHING`,
    args: ["rollout-board", "Created during rollout", null, 2, Date.now(), Date.now()],
  });
}

describe("upgrading a legacy single-user database", () => {
  it("preserves every legacy row and parks it behind the system account", async () => {
    await migrateToLatest();

    const counts = await Promise.all([
      fixture.db.select({ value: count() }).from(boards),
      fixture.db.select({ value: count() }).from(columns),
      fixture.db.select({ value: count() }).from(tasks),
      fixture.db.select({ value: count() }).from(labels),
      fixture.db.select({ value: count() }).from(taskLabels),
      fixture.db.select({ value: count() }).from(subtasks),
      fixture.db.select({ value: count() }).from(comments),
    ]);

    expect(counts.map(([row]) => row?.value)).toEqual([3, 3, 3, 2, 3, 2, 1]);

    const boardOwners = await fixture.db
      .select({ id: boards.id, ownerId: boards.ownerId })
      .from(boards);
    const owners = new Map(boardOwners.map((row) => [row.id, row.ownerId]));
    expect(owners.get("legacy-board-1")).toBe(LEGACY_WORKSPACE_ID);
    expect(owners.get("legacy-board-2")).toBe(LEGACY_WORKSPACE_ID);
    expect(owners.get("rollout-board")).toBeNull();

    const [legacyUser] = await fixture.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, LEGACY_WORKSPACE_ID));
    expect(legacyUser?.email).toBe("legacy-workspace@masar.invalid");

    const [foreignKeyProblem] = await fixture.client
      .execute("PRAGMA foreign_key_check")
      .then((result) => result.rows);
    expect(foreignKeyProblem).toBeUndefined();

    const boardColumns = await fixture.client
      .execute("PRAGMA table_info(boards)")
      .then((result) => result.rows.map((row) => row.name));
    expect(boardColumns).not.toContain("color");

    const taskColumns = await fixture.client
      .execute("PRAGMA table_info(tasks)")
      .then((result) => result.rows.map((row) => row.name));
    expect(taskColumns).toContain("complexity");
    expect(taskColumns).toContain("owner_id");
    const [legacyTask] = await fixture.db
      .select({ complexity: tasks.complexity, ownerId: tasks.ownerId })
      .from(tasks)
      .where(eq(tasks.id, "legacy-task-1"));
    expect(legacyTask?.complexity).toBeNull();
    expect(legacyTask?.ownerId).toBeNull();

    await fixture.db.insert(schema.syncState).values({ id: 1, deviceId: "migration-test" });
    await fixture.db
      .update(tasks)
      .set({ ownerId: "historical-owner" })
      .where(eq(tasks.id, "legacy-task-1"));
    const ownerChanges = await fixture.db
      .select({ data: schema.syncChanges.data })
      .from(schema.syncChanges)
      .where(eq(schema.syncChanges.entityId, "legacy-task-1"))
      .orderBy(desc(schema.syncChanges.id))
      .limit(1);
    expect(JSON.parse(ownerChanges[0]?.data ?? "{}").owner_id).toBe("historical-owner");

    await migrateDatabase(fixture.client, fixture.migrationsFolder);
    const [boardCount] = await fixture.db.select({ value: count() }).from(boards);
    expect(boardCount?.value).toBe(3);
  });

  it("assigns existing boards to their owner's default project and defaults type to kanban", async () => {
    await migrateToLatest();

    // One "General" project per owner. The legacy boards share the
    // legacy-workspace owner; the rollout board is unowned, so it is left
    // unscoped for the legacy claim (its owner_id is null too).
    const projectRows = await fixture.db
      .select({ id: projects.id, ownerId: projects.ownerId, name: projects.name })
      .from(projects);
    expect(projectRows).toHaveLength(1);
    expect(projectRows[0]).toMatchObject({
      id: `default-project-${LEGACY_WORKSPACE_ID}`,
      ownerId: LEGACY_WORKSPACE_ID,
      name: "General",
    });

    const boardRows = await fixture.db
      .select({ id: boards.id, projectId: boards.projectId, type: boards.type })
      .from(boards);
    const byId = new Map(boardRows.map((row) => [row.id, row]));
    expect(byId.get("legacy-board-1")?.projectId).toBe(`default-project-${LEGACY_WORKSPACE_ID}`);
    expect(byId.get("legacy-board-2")?.projectId).toBe(`default-project-${LEGACY_WORKSPACE_ID}`);
    expect(byId.get("rollout-board")?.projectId).toBeNull();
    expect(boardRows.every((row) => row.type === "kanban")).toBe(true);

    const [foreignKeyProblem] = await fixture.client
      .execute("PRAGMA foreign_key_check")
      .then((result) => result.rows);
    expect(foreignKeyProblem).toBeUndefined();
  });

  it("claims legacy and unowned boards only for an explicit, confirmed account", async () => {
    await migrateToLatest();

    const owner = await createTestUser(fixture.db, {
      id: randomUUID(),
      name: "Workspace owner",
      email: "owner@example.com",
    });

    const dryRun = await claimLegacyWorkspace(fixture.db, "OWNER@example.com", {
      dryRun: true,
    });
    expect(dryRun).toMatchObject({
      ownerEmail: owner.email,
      boardCount: 3,
      dryRun: true,
    });

    const unclaimed = await fixture.db.select({ ownerId: boards.ownerId }).from(boards);
    expect(unclaimed.every((row) => row.ownerId !== owner.id)).toBe(true);

    const result = await claimLegacyWorkspace(fixture.db, owner.email);
    expect(result).toMatchObject({
      ownerEmail: owner.email,
      boardCount: 3,
      dryRun: false,
    });

    const claimed = await fixture.db
      .select({ ownerId: boards.ownerId, projectId: boards.projectId })
      .from(boards);
    expect(claimed).toHaveLength(3);
    expect(claimed.every((row) => row.ownerId === owner.id)).toBe(true);
    expect(claimed.every((row) => Boolean(row.projectId))).toBe(true);

    const claimedProjects = await fixture.db.select({ ownerId: projects.ownerId }).from(projects);
    expect(claimedProjects.every((row) => row.ownerId === owner.id)).toBe(true);

    // Labels follow their parents to the account and survive the legacy
    // user's deletion.
    const claimedLabels = await fixture.db.select({ ownerId: labels.ownerId }).from(labels);
    expect(claimedLabels).toHaveLength(2);
    expect(claimedLabels.every((row) => row.ownerId === owner.id)).toBe(true);

    const [legacyUser] = await fixture.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, LEGACY_WORKSPACE_ID));
    expect(legacyUser).toBeUndefined();
  });
});

describe("0013 recursive folders", () => {
  it("adds the folder tree, nullable space folder, and sync snapshots backward-compatibly", async () => {
    await migrateToLatest();

    const folderColumns = await fixture.client
      .execute("PRAGMA table_info(folders)")
      .then((result) => result.rows.map((row) => row.name));
    expect(folderColumns).toEqual([
      "id",
      "owner_id",
      "project_id",
      "parent_id",
      "name",
      "position",
      "created_at",
      "updated_at",
    ]);

    const boardColumns = await fixture.client
      .execute("PRAGMA table_info(boards)")
      .then((result) => result.rows.map((row) => row.name));
    expect(boardColumns).toContain("folder_id");

    // The rollout board predates folders and must remain a root-level space.
    const [rolloutBoard] = await fixture.db
      .select({ folderId: boards.folderId })
      .from(boards)
      .where(eq(boards.id, "rollout-board"));
    expect(rolloutBoard?.folderId).toBeNull();

    const snapshotTriggers = await fixture.client.execute(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'trigger' AND name IN
         ('sync_folders_insert', 'sync_folders_update', 'sync_folders_delete',
          'sync_boards_insert', 'sync_boards_update', 'sync_boards_delete')`,
    );
    const triggerSql = new Map(
      snapshotTriggers.rows.map((row) => [String(row.name), String(row.sql)]),
    );
    expect(triggerSql.get("sync_folders_insert")).toContain("'parent_id'");
    expect(triggerSql.get("sync_boards_insert")).toContain("'folder_id'");
    expect(triggerSql.get("sync_boards_update")).toContain("'folder_id'");

    const owner = await createTestUser(fixture.db, {
      id: randomUUID(),
      name: "Folder owner",
      email: `folders-${randomUUID()}@example.test`,
    });
    const projectId = randomUUID();
    await fixture.db.insert(schema.projects).values({
      id: projectId,
      ownerId: owner.id,
      name: "Folder project",
      position: 0,
    });
    // Sync triggers are gated on an existing idle sync_state row, which the
    // app normally creates on first launch.
    await fixture.client.execute(
      `INSERT OR IGNORE INTO sync_state (id, device_id, last_revision, bootstrapped, applying)
       VALUES (1, 'migration-test', 0, 0, 0)`,
    );
    const rootId = randomUUID();
    const childId = randomUUID();
    await fixture.db.insert(schema.folders).values([
      {
        id: rootId,
        ownerId: owner.id,
        projectId,
        parentId: null,
        name: "Root",
        position: 0,
      },
      {
        id: childId,
        ownerId: owner.id,
        projectId,
        parentId: rootId,
        name: "Child",
        position: 0,
      },
    ]);

    const changes = await fixture.client.execute({
      sql: `SELECT entity_id, data FROM sync_changes
            WHERE entity_type = 'folder' AND entity_id IN (?, ?)`,
      args: [rootId, childId],
    });
    expect(changes.rows).toHaveLength(2);
    const childChange = changes.rows.find((row) => row.entity_id === childId);
    expect(JSON.parse(String(childChange?.data))).toMatchObject({
      id: childId,
      project_id: projectId,
      parent_id: rootId,
      name: "Child",
    });

    // A legacy-style board insert still works without the folder column.
    await fixture.client.execute({
      sql: `INSERT INTO boards (id, name, description, position, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [randomUUID(), "Inserted after folders", null, 3, Date.now(), Date.now()],
    });
    const [foreignKeyProblem] = await fixture.client
      .execute("PRAGMA foreign_key_check")
      .then((result) => result.rows);
    expect(foreignKeyProblem).toBeUndefined();
  });
});
