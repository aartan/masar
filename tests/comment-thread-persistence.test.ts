import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { migrateDatabase } from "@/db/migrate";
import { comments } from "@/db/schema";
import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment, deleteComment, listComments } from "@/lib/server/comments";
import { createProject } from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
import { applyUpsert } from "@/sync/apply";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

const MIGRATIONS = join(process.cwd(), "drizzle");
let test: TestDatabase;
let owner: { id: string; name: string; email: string };

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db);
});

afterEach(async () => {
  await test.client.execute("delete from sync_changes");
  await test.client.execute("delete from comments");
});

async function seedTask() {
  const project = await createProject({ name: "Threads" }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  return createTask(board.id, { columnId: column.id, title: "Track threads" }, owner.id, test.db);
}

describe("local comment canonicalisation", () => {
  it("attaches a reply-to-reply directly to the root", async () => {
    const task = await seedTask();
    const root = await createComment({ taskId: task.id }, { body: "Root" }, owner.id, test.db);
    const reply = await createComment(
      { taskId: task.id },
      { body: "Reply", parentId: root.id },
      owner.id,
      test.db,
    );
    const nested = await createComment(
      { taskId: task.id },
      { body: "Nested", parentId: reply.id },
      owner.id,
      test.db,
    );

    expect(nested.parentId).toBe(root.id);
    const rows = await listComments(task.id, owner.id, test.db);
    expect(rows.find((row) => row.id === nested.id)?.parentId).toBe(root.id);
  });

  it("rejects new replies on a soft-deleted root", async () => {
    const task = await seedTask();
    const root = await createComment({ taskId: task.id }, { body: "Root" }, owner.id, test.db);
    await createComment(
      { taskId: task.id },
      { body: "Reply", parentId: root.id },
      owner.id,
      test.db,
    );
    await deleteComment(root.id, owner.id, test.db);

    await expect(
      createComment(
        { taskId: task.id },
        { body: "Too late", parentId: root.id },
        owner.id,
        test.db,
      ),
    ).rejects.toThrow(/deleted/i);
  });

  it("normalizes nested replies arriving through local sync apply", async () => {
    const task = await seedTask();
    const base = {
      task_id: task.id,
      author: "Ada",
      author_id: "user-ada",
      body: "Remote",
      created_at: 1_790_000_000_000,
      updated_at: 1_790_000_000_000,
    };
    const tx = await test.client.transaction("write");
    try {
      await applyUpsert(tx, {
        entityType: "comment",
        entityId: "remote-root",
        deleted: false,
        data: { ...base, id: "remote-root" },
        updatedAt: new Date().toISOString(),
      });
      await applyUpsert(tx, {
        entityType: "comment",
        entityId: "remote-reply",
        deleted: false,
        data: { ...base, id: "remote-reply", parent_id: "remote-root" },
        updatedAt: new Date().toISOString(),
      });
      await applyUpsert(tx, {
        entityType: "comment",
        entityId: "remote-nested",
        deleted: false,
        data: { ...base, id: "remote-nested", parent_id: "remote-reply" },
        updatedAt: new Date().toISOString(),
      });
      await tx.commit();
    } finally {
      tx.close();
    }

    const [row] = await test.db.select().from(comments).where(eq(comments.id, "remote-nested"));
    expect(row?.parentId).toBe("remote-root");
  });
});

describe("comment thread migration backfill", () => {
  it("flattens nested, orphaned and cyclic chains while preserving rows and outbox", async () => {
    const task = await seedTask();
    const ts = 1_700_000_000_000;
    const insert = async (
      id: string,
      parentId: string | null,
      createdAt: number,
      extra: { body?: string; deleted?: number; edited?: number } = {},
    ) => {
      await test.client.execute({
        sql: `insert into comments (id, task_id, author, author_id, parent_id, body, deleted, edited, created_at, updated_at)
              values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          task.id,
          "Legacy",
          "legacy-user",
          parentId,
          extra.body ?? `Body ${id}`,
          extra.deleted ?? 0,
          extra.edited ?? 0,
          createdAt,
          createdAt + 1,
        ],
      });
    };
    await insert("root", null, ts);
    await insert("r1", "root", ts + 1);
    await insert("r2", "r1", ts + 2, { edited: 1 });
    await insert("r3", "r2", ts + 3);
    await insert("orphan", "missing-parent", ts + 4, { deleted: 1 });
    await insert("child", "orphan", ts + 5);
    await insert("cycle-b", "cycle-a", ts + 7);
    await insert("cycle-a", "cycle-b", ts + 6);
    await insert("self", "self", ts + 8);
    await test.client.execute("delete from sync_changes");
    await test.client.execute(
      "insert or replace into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying) values (1, 'device-a', null, 0, null, 0, 0)",
    );
    const pending = JSON.stringify({
      id: "r2",
      task_id: task.id,
      author: "Legacy",
      author_id: "legacy-user",
      parent_id: "r1",
      body: "Body r2",
      deleted: 0,
      edited: 1,
      created_at: ts + 2,
      updated_at: ts + 3,
    });
    await test.client.execute({
      sql: `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
            values ('comment', 'r2', 0, ?, ?)`,
      args: [pending, ts + 3],
    });

    await migrateDatabase(test.client, MIGRATIONS);

    const rows = await test.client.execute(
      "select id, parent_id, body, deleted, edited, created_at from comments order by id",
    );
    const parentOf = new Map(rows.rows.map((row) => [String(row.id), row.parent_id ?? null]));
    expect(parentOf.get("root")).toBeNull();
    expect(parentOf.get("r1")).toBe("root");
    expect(parentOf.get("r2")).toBe("root");
    expect(parentOf.get("r3")).toBe("root");
    expect(parentOf.get("orphan")).toBeNull();
    expect(parentOf.get("child")).toBe("orphan");
    expect(parentOf.get("cycle-a")).toBeNull();
    expect(parentOf.get("cycle-b")).toBe("cycle-a");
    expect(parentOf.get("self")).toBeNull();
    const r2 = rows.rows.find((row) => row.id === "r2");
    expect(r2?.body).toBe("Body r2");
    expect(Number(r2?.edited)).toBe(1);
    const orphan = rows.rows.find((row) => row.id === "orphan");
    expect(Number(orphan?.deleted)).toBe(1);

    const outbox = await test.client.execute(
      "select entity_id, data from sync_changes where entity_type = 'comment'",
    );
    expect(outbox.rows).toHaveLength(1);
    const queued = JSON.parse(String(outbox.rows[0]!.data)) as Record<string, unknown>;
    expect(queued.parent_id).toBe("root");
    const state = await test.client.execute("select applying from sync_state where id = 1");
    expect(Number(state.rows[0]?.applying)).toBe(0);

    // Idempotent: a second run changes nothing and adds no outbox rows.
    await migrateDatabase(test.client, MIGRATIONS);
    const outboxAfter = await test.client.execute(
      "select count(*) as count from sync_changes where entity_type = 'comment'",
    );
    expect(Number(outboxAfter.rows[0]?.count)).toBe(1);
  });
});
