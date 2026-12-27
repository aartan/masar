import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SOURCE_MIGRATIONS = join(process.cwd(), "drizzle");
const BEFORE_DEPENDENCIES_IDX = 17; // 0017 is the last migration without task_dependencies

describe("task_dependencies migration", () => {
  let directory!: string;
  let client!: Client;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "masar-dependencies-migration-"));
    client = createClient({ url: `file:${join(directory, "test.db")}` });
  });

  afterEach(() => {
    client?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  /** Builds a migration tree through 0017 so the test upgrades a pre-feature DB. */
  function migrateThrough0017(): string {
    const folder = join(directory, "drizzle-prefix");
    cpSync(SOURCE_MIGRATIONS, folder, { recursive: true, force: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number }>;
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= BEFORE_DEPENDENCIES_IDX);
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    return folder;
  }

  async function outboxRows(): Promise<Array<Record<string, unknown>>> {
    const result = await client.execute(
      "select entity_type, entity_id, deleted, data from sync_changes order by updated_at",
    );
    return result.rows.map((row) => ({
      entityType: row.entity_type,
      entityId: row.entity_id,
      deleted: row.deleted,
      data: JSON.parse(String(row.data)),
    }));
  }

  /**
   * Outbox triggers are armed once the sync_state row exists (prepareSync in
   * production); a fresh migrated DB has no row and the guard is inert.
   */
  async function seedSyncState(): Promise<void> {
    await client.execute(
      `insert into sync_state (id, device_id, last_revision, last_synced_at, bootstrapped, applying)
       values (1, 'test-device', 0, null, 1, 0)`,
    );
  }

  async function insertWorkspaceFixtures(): Promise<{ a: string; b: string }> {
    const timestamp = 1_700_000_000_000;
    const boardId = randomUUID();
    const todoId = randomUUID();
    const a = randomUUID();
    const b = randomUUID();
    await client.batch(
      [
        `INSERT INTO projects (id, name, position, archived, created_at, updated_at) VALUES
          ('project-1', 'Fixture project', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO boards (id, project_id, type, name, position, created_at, updated_at) VALUES
          ('${boardId}', 'project-1', 'kanban', 'Fixture board', 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
          ('${todoId}', '${boardId}', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO tasks (id, board_id, column_id, title, description, priority, position, created_at, updated_at) VALUES
          ('${a}', '${boardId}', '${todoId}', 'Task A', NULL, 'none', 0, ${timestamp}, ${timestamp}),
          ('${b}', '${boardId}', '${todoId}', 'Task B', NULL, 'none', 1, ${timestamp}, ${timestamp})`,
      ],
      "write",
    );
    return { a, b };
  }

  it("applies on top of a pre-feature database without touching existing tasks", async () => {
    const folder = migrateThrough0017();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { a, b } = await insertWorkspaceFixtures();

    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    await seedSyncState();

    const table = await client.execute(
      "select name from sqlite_master where type = 'table' and name = 'task_dependencies'",
    );
    expect(table.rows.length).toBe(1);

    const tasks = await client.execute("select id from tasks order by title");
    expect(tasks.rows.map((row) => String(row.id))).toEqual([a, b]);
  });

  it("captures edge inserts and deletes in the sync outbox with a composite entity id", async () => {
    const folder = migrateThrough0017();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { a, b } = await insertWorkspaceFixtures();
    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    await seedSyncState();

    await client.execute(
      "insert into task_dependencies (task_id, depends_on_task_id) values (?, ?)",
      [b, a],
    );
    const inserted = await outboxRows();
    const insertedEdge = inserted.find(
      (row) => row.entityType === "task_dependency" && row.deleted === 0,
    );
    expect(insertedEdge).toBeDefined();
    expect(insertedEdge!.entityId).toBe(`${b}:${a}`);
    expect(insertedEdge!.data).toEqual({ task_id: b, depends_on_task_id: a });

    await client.execute(
      "delete from task_dependencies where task_id = ? and depends_on_task_id = ?",
      [b, a],
    );
    const afterDelete = await outboxRows();
    const tombstone = afterDelete.find(
      (row) => row.entityType === "task_dependency" && row.deleted === 1,
    );
    expect(tombstone).toBeDefined();
    expect(tombstone!.entityId).toBe(`${b}:${a}`);
    expect(tombstone!.data).toEqual({ task_id: b, depends_on_task_id: a });
  });

  it("cascades edges in both directions when a task is deleted and tombstones them", async () => {
    const folder = migrateThrough0017();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { a, b } = await insertWorkspaceFixtures();
    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    await seedSyncState();

    // b depends on a; c depends on b — deleting b must remove both edges.
    const c = randomUUID();
    await client.execute(
      `insert into tasks (id, board_id, column_id, title, priority, position, created_at, updated_at)
       select '${c}', board_id, column_id, 'Task C', priority, 2, created_at, updated_at
       from tasks where id = '${b}' limit 1`,
    );
    await client.execute(
      "insert into task_dependencies (task_id, depends_on_task_id) values (?, ?), (?, ?)",
      [b, a, c, b],
    );

    await client.execute("delete from tasks where id = ?", [b]);

    const edges = await client.execute("select task_id, depends_on_task_id from task_dependencies");
    expect(edges.rows.length).toBe(0);

    const tombstones = (await outboxRows()).filter(
      (row) => row.entityType === "task_dependency" && row.deleted === 1,
    );
    expect(tombstones).toHaveLength(2);
    const tombstonedIds = tombstones.map((row) => row.entityId).sort();
    expect(tombstonedIds).toEqual([`${b}:${a}`, `${c}:${b}`].sort());
  });

  it("suppresses edge outbox rows while a remote batch is applying", async () => {
    const folder = migrateThrough0017();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { a, b } = await insertWorkspaceFixtures();
    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    await seedSyncState();

    await client.execute("update sync_state set applying = 1 where id = 1");
    await client.execute(
      "insert into task_dependencies (task_id, depends_on_task_id) values (?, ?)",
      [b, a],
    );

    const rows = await outboxRows();
    expect(rows.filter((row) => row.entityType === "task_dependency")).toHaveLength(0);
  });
});
