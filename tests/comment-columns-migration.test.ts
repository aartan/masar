import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppDatabase } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import * as schema from "@/db/schema";
import { createTestDatabase } from "./helpers/test-db";

const SOURCE_MIGRATIONS = join(process.cwd(), "drizzle");

interface Fixture {
  client: Client;
  db: AppDatabase;
  migrationsFolder: string;
  close: () => void;
}

let fixture: Fixture;

/** Legacy tree containing only migration 0000, like the shipped single-user app. */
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

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "masar-comment-migration-"));
  const client = createClient({ url: `file:${join(directory, "legacy.db")}` });
  const db = drizzle(client, { schema });
  const migrationsFolder = join(directory, "drizzle");

  writeLegacyMigrationTree(migrationsFolder);
  await migrate(db, { migrationsFolder });

  // A comment shaped exactly like the pre-collaboration schema wrote it.
  const timestamp = 1_700_000_000_000;
  await client.batch(
    [
      `INSERT INTO boards (id, name, description, color, position, created_at, updated_at) VALUES
         ('legacy-board', 'Legacy', NULL, 'sage', 0, ${timestamp}, ${timestamp})`,
      `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
         ('legacy-column', 'legacy-board', 'To do', 0, 0, ${timestamp}, ${timestamp})`,
      `INSERT INTO tasks (id, board_id, column_id, title, description, priority, position, created_at, updated_at) VALUES
         ('legacy-task', 'legacy-board', 'legacy-column', 'Keep comments', NULL, 'none', 0, ${timestamp}, ${timestamp})`,
      `INSERT INTO comments (id, task_id, author, body, created_at) VALUES
         ('legacy-comment', 'legacy-task', 'Ada', 'Old comment', ${timestamp})`,
    ],
    "write",
  );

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
  fixture?.close();
});

describe("comment collaboration columns migration", () => {
  it("adds the new columns without disturbing legacy rows", async () => {
    await migrateDatabase(fixture.client, SOURCE_MIGRATIONS);

    const columns = await fixture.client
      .execute("PRAGMA table_info(comments)")
      .then((result) => result.rows.map((row) => String(row.name)));
    for (const name of [
      "author_id",
      "parent_id",
      "deleted",
      "whiteboard_id",
      "note_id",
      "edited",
    ]) {
      expect(columns).toContain(name);
    }

    const [legacy] = await fixture.db.select().from(schema.comments);
    expect(legacy).toMatchObject({
      id: "legacy-comment",
      taskId: "legacy-task",
      author: "Ada",
      body: "Old comment",
      authorId: null,
      parentId: null,
      whiteboardId: null,
      noteId: null,
      deleted: false,
      edited: false,
    });
  });

  it("still captures new columns into the sync outbox after the rebuild", async () => {
    await migrateDatabase(fixture.client, SOURCE_MIGRATIONS);

    // Outbox triggers only fire once sync_state exists (prepareSync seeds it).
    await fixture.client.execute(
      `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
       values (1, 'test-device', null, 0, null, 0, 0)`,
    );

    const timestamp = Date.now();
    await fixture.client.execute({
      sql: `INSERT INTO comments (id, task_id, author, author_id, parent_id, body, deleted, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "new-comment",
        "legacy-task",
        "Ada Lovelace",
        "premium-user-123",
        null,
        "Fresh comment",
        0,
        timestamp,
        timestamp,
      ],
    });

    const rows = await fixture.client
      .execute(
        "select data from sync_changes where entity_type = 'comment' and entity_id = 'new-comment'",
      )
      .then((result) => result.rows);
    expect(rows).toHaveLength(1);
    const data = JSON.parse(String(rows[0]!.data)) as Record<string, unknown>;
    expect(data).toMatchObject({
      id: "new-comment",
      task_id: "legacy-task",
      author: "Ada Lovelace",
      author_id: "premium-user-123",
      parent_id: null,
      whiteboard_id: null,
      note_id: null,
      deleted: 0,
      edited: 0,
    });

    await fixture.client.execute(
      "update comments set body = 'Revised', edited = 1 where id = 'new-comment'",
    );
    const updated = await fixture.client
      .execute(
        "select data from sync_changes where entity_type = 'comment' and entity_id = 'new-comment' order by id desc limit 1",
      )
      .then((result) => result.rows);
    expect(JSON.parse(String(updated[0]!.data))).toMatchObject({
      body: "Revised",
      edited: 1,
    });
  });
});

describe("comment collaboration columns on a fresh database", () => {
  it("applies whiteboard and note comment round-trips through the outbox", async () => {
    const fresh = await createTestDatabase();
    try {
      await fresh.client.execute(
        `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
         values (1, 'test-device', null, 0, null, 0, 0)`,
      );
      const boardId = "whiteboard-1";
      const noteBoardId = "note-board-1";
      await fresh.client.batch(
        [
          `INSERT INTO boards (id, name, type, position, created_at, updated_at) VALUES
             ('${boardId}', 'Sketch', 'whiteboard', 0, ${Date.now()}, ${Date.now()})`,
          `INSERT INTO boards (id, name, type, position, created_at, updated_at) VALUES
             ('${noteBoardId}', 'Doc', 'note', 1, ${Date.now()}, ${Date.now()})`,
          `INSERT INTO whiteboards (board_id, scene, updated_at) VALUES ('${boardId}', '{}', ${Date.now()})`,
          `INSERT INTO notes (board_id, document, updated_at) VALUES ('${noteBoardId}', '[]', ${Date.now()})`,
        ],
        "write",
      );

      const timestamp = Date.now();
      await fresh.client.execute({
        sql: `INSERT INTO comments (id, whiteboard_id, author, body, deleted, created_at, updated_at)
              VALUES ('whiteboard-comment', ?, 'Ada', 'On canvas', 0, ?, ?)`,
        args: [boardId, timestamp, timestamp],
      });
      await fresh.client.execute({
        sql: `INSERT INTO comments (id, note_id, author, body, deleted, created_at, updated_at)
              VALUES ('note-comment', ?, 'Ada', 'On note', 0, ?, ?)`,
        args: [noteBoardId, timestamp, timestamp],
      });

      const rows = await fresh.client
        .execute(
          "select entity_id, data from sync_changes where entity_type = 'comment' order by entity_id",
        )
        .then((result) => result.rows);
      expect(rows).toHaveLength(2);
      const byId = new Map(
        rows.map((row) => [
          String(row.entity_id),
          JSON.parse(String(row.data)) as Record<string, unknown>,
        ]),
      );
      expect(byId.get("whiteboard-comment")).toMatchObject({
        whiteboard_id: boardId,
        task_id: null,
      });
      expect(byId.get("note-comment")).toMatchObject({
        note_id: noteBoardId,
        task_id: null,
      });
    } finally {
      await fresh.close();
    }
  });
});
