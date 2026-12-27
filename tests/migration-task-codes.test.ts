import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateDatabase } from "@/db/migrate";
import { deriveTaskCode } from "@/lib/server/task-codes";

const SOURCE_MIGRATIONS = join(process.cwd(), "drizzle");
const BEFORE_TASK_CODES_IDX = 20; // 0020 is the last migration without tasks.code

describe("tasks.code migration", () => {
  let directory!: string;
  let client!: Client;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "masar-task-codes-migration-"));
    client = createClient({ url: `file:${join(directory, "test.db")}` });
  });

  afterEach(() => {
    client?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  /** Builds a migration tree through 0020 so the test upgrades a pre-feature DB. */
  function migrateThrough0020(): string {
    const folder = join(directory, "drizzle-prefix");
    cpSync(SOURCE_MIGRATIONS, folder, { recursive: true, force: true });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number }>;
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= BEFORE_TASK_CODES_IDX);
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    return folder;
  }

  async function insertWorkspaceFixtures(): Promise<{
    taskId: string;
    boardId: string;
    columnId: string;
  }> {
    const timestamp = 1_700_000_000_000;
    const boardId = randomUUID();
    const columnId = randomUUID();
    const taskId = randomUUID();
    await client.batch(
      [
        `INSERT INTO projects (id, name, position, archived, created_at, updated_at) VALUES
          ('project-codes', 'Fixture project', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO boards (id, project_id, type, name, position, created_at, updated_at) VALUES
          ('${boardId}', 'project-codes', 'kanban', 'Fixture board', 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
          ('${columnId}', '${boardId}', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at) VALUES
          ('${taskId}', '${boardId}', '${columnId}', 'Legacy task', 'none', 0, ${timestamp}, ${timestamp})`,
      ],
      "write",
    );
    return { taskId, boardId, columnId };
  }

  it("adds the nullable code column and a unique index on a pre-feature database", async () => {
    const folder = migrateThrough0020();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { boardId, columnId } = await insertWorkspaceFixtures();

    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    const columns = await client.execute("PRAGMA table_info(tasks)");
    const codeColumn = columns.rows.find((row) => row.name === "code");
    expect(codeColumn).toBeDefined();
    // Nullable at the SQLite level (backfill fills existing rows afterwards).
    expect(Number(codeColumn?.notnull)).toBe(0);

    const indexes = await client.execute("PRAGMA index_list(tasks)");
    const uniqueIndex = indexes.rows.find((row) => row.name === "tasks_code_unique");
    expect(uniqueIndex).toBeDefined();
    expect(Number(uniqueIndex?.unique)).toBe(1);

    // The unique index is enforced by the database, while NULLs stay distinct.
    const first = randomUUID();
    const second = randomUUID();
    await client.execute(
      `INSERT INTO tasks (id, board_id, column_id, title, priority, position, code, created_at, updated_at)
       VALUES (?, ?, ?, 'With code', 'none', 0, 'K7F291', 1, 1)`,
      [first, boardId, columnId],
    );
    await expect(
      client.execute(
        `INSERT INTO tasks (id, board_id, column_id, title, priority, position, code, created_at, updated_at)
         VALUES (?, ?, ?, 'Duplicate code', 'none', 0, 'K7F291', 1, 1)`,
        [second, boardId, columnId],
      ),
    ).rejects.toThrow(/UNIQUE/i);
  });

  /** Inserts tasks with explicit ids on a pre-0021 database (no code column yet). */
  async function insertLegacyTasks(
    ids: string[],
    fixture: { boardId: string; columnId: string },
  ): Promise<void> {
    for (const [position, id] of ids.entries()) {
      await client.execute(
        `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'none', ?, 1, 1)`,
        [id, fixture.boardId, fixture.columnId, `Task ${id}`, position],
      );
    }
  }

  async function taskCodes(): Promise<Map<string, string | null>> {
    const result = await client.execute("SELECT id, code FROM tasks ORDER BY id");
    return new Map(
      result.rows.map((row) => [
        String(row.id),
        row.code === null || row.code === undefined ? null : String(row.code),
      ]),
    );
  }

  it("backfills existing tasks from their UUIDs deterministically and is idempotent", async () => {
    const folder = migrateThrough0020();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const fixture = await insertWorkspaceFixtures();
    const legacyId = "legacy-task-1";
    await insertLegacyTasks([legacyId], fixture);

    await migrateDatabase(client, SOURCE_MIGRATIONS);

    const codes = await taskCodes();
    for (const [id, code] of codes) {
      expect(code).toBe(deriveTaskCode(id));
    }

    await migrateDatabase(client, SOURCE_MIGRATIONS);
    expect(await taskCodes()).toEqual(codes);
  });

  it("assigns a colliding pair canonically by ascending UUID order, independent of insertion order", async () => {
    const smaller = "00000000-0000-4000-8000-00000000000a";
    const larger = "00000000-0000-4000-8000-00000000000b";
    const fakeDerive = (id: string, length = 6) => {
      const base = "K7F291";
      if (length === 6) return base;
      const tail = id.replace(/-/g, "").slice(-2).toUpperCase();
      return `${base}${tail.repeat(length)}`.slice(0, length);
    };

    async function runWithInsertOrder(order: string[]): Promise<Map<string, string | null>> {
      const orderDir = mkdtempSync(join(tmpdir(), "masar-task-codes-order-"));
      const orderClient = createClient({ url: `file:${join(orderDir, "test.db")}` });
      try {
        const prefixFolder = join(orderDir, "drizzle-prefix");
        cpSync(SOURCE_MIGRATIONS, prefixFolder, { recursive: true, force: true });
        const journalPath = join(prefixFolder, "meta", "_journal.json");
        const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
          entries: Array<{ idx: number }>;
        };
        journal.entries = journal.entries.filter((entry) => entry.idx <= BEFORE_TASK_CODES_IDX);
        writeFileSync(journalPath, JSON.stringify(journal, null, 2));
        await migrate(drizzle(orderClient), { migrationsFolder: prefixFolder });

        const boardId = randomUUID();
        const columnId = randomUUID();
        await orderClient.batch(
          [
            `INSERT INTO projects (id, name, position, archived, created_at, updated_at) VALUES
              ('project-order', 'Order project', 0, 0, 1, 1)`,
            `INSERT INTO boards (id, project_id, type, name, position, created_at, updated_at) VALUES
              ('${boardId}', 'project-order', 'kanban', 'Order board', 0, 1, 1)`,
            `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
              ('${columnId}', '${boardId}', 'To Do', 0, 0, 1, 1)`,
          ],
          "write",
        );
        for (const [position, id] of order.entries()) {
          await orderClient.execute(
            `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'none', ?, 1, 1)`,
            [id, boardId, columnId, `Task ${id}`, position],
          );
        }

        await migrateDatabase(orderClient, SOURCE_MIGRATIONS, { deriveTaskCode: fakeDerive });

        const result = await orderClient.execute("SELECT id, code FROM tasks ORDER BY id");
        return new Map(
          result.rows.map((row) => [
            String(row.id),
            row.code === null || row.code === undefined ? null : String(row.code),
          ]),
        );
      } finally {
        orderClient.close();
        rmSync(orderDir, { recursive: true, force: true });
      }
    }

    const forward = await runWithInsertOrder([smaller, larger]);
    const reverse = await runWithInsertOrder([larger, smaller]);

    for (const codes of [forward, reverse]) {
      expect(codes.get(smaller)).toBe("K7F291");
      expect(codes.get(larger)).toBe(fakeDerive(larger, 9));
    }
    expect(forward).toEqual(reverse);
  });

  it("fills only missing codes and preserves codes that already exist", async () => {
    // Schema applied without the backfill, as after an interrupted/partial run.
    const folder = migrateThrough0020();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const fixture = await insertWorkspaceFixtures();
    await insertLegacyTasks(["legacy-keep", "legacy-fill"], fixture);
    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    await client.execute("UPDATE tasks SET code = 'ZZZZZ9' WHERE id = 'legacy-keep'");

    await migrateDatabase(client, SOURCE_MIGRATIONS);

    const codes = await taskCodes();
    expect(codes.get("legacy-keep")).toBe("ZZZZZ9");
    expect(codes.get("legacy-fill")).toBe(deriveTaskCode("legacy-fill"));
  });

  it("recreates the task sync triggers with code in the outbox payload", async () => {
    const folder = migrateThrough0020();
    await migrate(drizzle(client), { migrationsFolder: folder });
    const { boardId, columnId } = await insertWorkspaceFixtures();

    await migrate(drizzle(client), { migrationsFolder: SOURCE_MIGRATIONS });

    const triggers = await client.execute(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'trigger' AND name IN
         ('sync_tasks_insert', 'sync_tasks_update')`,
    );
    expect(triggers.rows).toHaveLength(2);
    for (const row of triggers.rows) {
      expect(String(row.sql)).toContain("'code'");
    }

    await client.execute(
      `INSERT INTO sync_state (id, device_id, last_revision, bootstrapped, applying)
       VALUES (1, 'test-device', 0, 1, 0)`,
    );
    const taskId = randomUUID();
    await client.execute(
      `INSERT INTO tasks (id, board_id, column_id, title, priority, position, code, created_at, updated_at)
       VALUES (?, ?, ?, 'Synced task', 'none', 0, '9BW5WA', 1, 1)`,
      [taskId, boardId, columnId],
    );

    const changes = await client.execute({
      sql: "SELECT entity_type, entity_id, data FROM sync_changes WHERE entity_id = ?",
      args: [taskId],
    });
    const payload = JSON.parse(String(changes.rows[0]?.data));
    expect(payload).toMatchObject({ id: taskId, code: "9BW5WA" });
  });
});
