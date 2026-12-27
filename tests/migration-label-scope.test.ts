import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type Client } from "@libsql/client";
import { count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppDatabase } from "@/db";
import { migrateDatabase } from "@/db/migrate";
import * as schema from "@/db/schema";
import { labels, projects, taskLabels } from "@/db/schema";

const SOURCE_MIGRATIONS = join(process.cwd(), "drizzle");

interface MigrationFixture {
  client: Client;
  db: AppDatabase;
  migrationsFolder: string;
  close: () => void;
}

let fixture: MigrationFixture;

/**
 * Builds a migration tree containing everything up to (but excluding) the
 * label-scope migration, so the test can reproduce a database still running
 * board-scoped labels.
 */
function writePreLabelScopeTree(target: string): void {
  mkdirSync(join(target, "meta"), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(SOURCE_MIGRATIONS, "meta", "_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.filter((entry) => entry.tag < "0020_");
  // Copy only the migrations the filtered journal references, so newer
  // migrations never leak into the pre-label-scope tree.
  for (const entry of journal.entries) {
    copyFileSync(join(SOURCE_MIGRATIONS, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  }
  writeFileSync(join(target, "meta", "_journal.json"), JSON.stringify(journal, null, 2));
}

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "masar-label-scope-"));
  const client = createClient({ url: `file:${join(directory, "legacy.db")}` });
  const db = drizzle(client, { schema });
  const migrationsFolder = join(directory, "drizzle");

  writePreLabelScopeTree(migrationsFolder);
  await migrate(db, { migrationsFolder });

  const timestamp = 1_700_000_000_000;
  await client.batch(
    [
      `INSERT INTO users (id, name, email, created_at, updated_at) VALUES
        ('owner-1', 'Owner', 'owner@example.test', ${timestamp}, ${timestamp})`,
      `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at) VALUES
        ('project-1', 'owner-1', 'Alpha', 0, ${timestamp}, ${timestamp}),
        ('project-2', 'owner-1', 'Beta', 1, ${timestamp}, ${timestamp})`,
      `INSERT INTO boards (id, owner_id, project_id, type, name, position, created_at, updated_at) VALUES
        ('board-a', 'owner-1', 'project-1', 'kanban', 'Board A', 0, ${timestamp}, ${timestamp}),
        ('board-b', 'owner-1', 'project-1', 'kanban', 'Board B', 1, ${timestamp}, ${timestamp}),
        ('board-c', 'owner-1', NULL, 'kanban', 'Board C', 2, ${timestamp}, ${timestamp})`,
      `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at) VALUES
        ('column-a', 'board-a', 'To Do', 0, 0, ${timestamp}, ${timestamp}),
        ('column-b', 'board-b', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
      // Two same-named labels on two spaces of one project collide once they
      // become project labels; the earliest id survives and tasks are
      // repointed. The label on the project-less space stays board-scoped.
      `INSERT INTO labels (id, board_id, name, color, created_at, updated_at) VALUES
        ('label-design-a', 'board-a', 'Design', 'violet', ${timestamp}, ${timestamp}),
        ('label-design-b', 'board-b', 'Design', 'sky', ${timestamp}, ${timestamp}),
        ('label-bug', 'board-a', 'Bug', 'rose', ${timestamp}, ${timestamp}),
        ('label-orphan', 'board-c', 'Orphan', 'amber', ${timestamp}, ${timestamp})`,
      `INSERT INTO tasks (id, board_id, column_id, title, position, created_at, updated_at) VALUES
        ('task-a', 'board-a', 'column-a', 'Task A', 0, ${timestamp}, ${timestamp})`,
      `INSERT INTO task_labels (task_id, label_id) VALUES
        ('task-a', 'label-design-a'),
        ('task-a', 'label-design-b'),
        ('task-a', 'label-bug')`,
      // A real upgraded user database has the sync_state row the outbox
      // triggers gate on; without it the WHEN clause is NULL and capture is
      // suppressed.
      `INSERT INTO sync_state (id, device_id, applying) VALUES (1, 'test-device', 0)`,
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
  fixture.close();
});

describe("label-scope migration", () => {
  it("migrates board labels to their project and merges same-named collisions", async () => {
    cpSync(SOURCE_MIGRATIONS, fixture.migrationsFolder, {
      recursive: true,
      force: true,
    });
    await migrateDatabase(fixture.client, fixture.migrationsFolder);

    const rows = await fixture.db
      .select({
        id: labels.id,
        boardId: labels.boardId,
        projectId: labels.projectId,
        ownerId: labels.ownerId,
      })
      .from(labels);
    const byId = new Map(rows.map((row) => [row.id, row]));

    // The two colliding "Design" labels collapsed into the earliest one, now
    // scoped to the shared project, and ownership flowed from the board.
    expect(rows).toHaveLength(3);
    expect(byId.get("label-design-a")).toMatchObject({
      boardId: null,
      projectId: "project-1",
      ownerId: "owner-1",
    });
    expect(byId.get("label-design-b")).toBeUndefined();
    expect(byId.get("label-bug")).toMatchObject({ boardId: null, projectId: "project-1" });

    // The label on the project-less space keeps its board scope.
    expect(byId.get("label-orphan")).toMatchObject({
      boardId: "board-c",
      projectId: null,
      ownerId: "owner-1",
    });

    // Task associations survived the merge with no duplicate pairs.
    const [taskLabelCount] = await fixture.db
      .select({ value: count() })
      .from(taskLabels)
      .where(eq(taskLabels.taskId, "task-a"));
    expect(taskLabelCount?.value).toBe(2);
    const pairs = await fixture.db
      .select({ labelId: taskLabels.labelId })
      .from(taskLabels)
      .where(eq(taskLabels.taskId, "task-a"));
    expect(pairs.map((row) => row.labelId).sort()).toEqual(["label-bug", "label-design-a"]);

    // The scope changes were captured for sync: each migrated label queued an
    // update whose payload carries the new project_id and null board_id.
    const outbox = await fixture.client.execute(
      `select entity_id, data from sync_changes where entity_type = 'label' and deleted = 0`,
    );
    const updates = new Map(
      outbox.rows.map((row) => [String(row.entity_id), JSON.parse(String(row.data))]),
    );
    expect(updates.get("label-design-a")).toMatchObject({
      board_id: null,
      project_id: "project-1",
    });
    expect(updates.get("label-bug")).toMatchObject({ board_id: null, project_id: "project-1" });
    expect(updates.get("label-orphan")).toMatchObject({ board_id: "board-c", project_id: null });
    const deletions = await fixture.client.execute(
      `select entity_id from sync_changes where entity_type = 'label' and deleted = 1`,
    );
    expect(deletions.rows.map((row) => String(row.entity_id))).toEqual(["label-design-b"]);

    // Deleting a project still cascades its labels.
    await fixture.db.delete(projects).where(eq(projects.id, "project-1"));
    const [remaining] = await fixture.db.select({ value: count() }).from(labels);
    expect(remaining?.value).toBe(1);
  });
});
