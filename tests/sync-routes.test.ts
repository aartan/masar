import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { createLocalApp } from "@/server/app";
import { boards, columns, comments, folders, projects, taskDependencies, tasks } from "@/db/schema";
import { getDb } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { createTask } from "@/lib/server/tasks";
import { deriveTaskCode } from "@/lib/server/task-codes";
import { listPendingChanges } from "@/sync/outbox";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
  app = createLocalApp();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.client.execute("delete from folders");
  await test.client.execute("delete from projects");
  await test.client.execute("delete from sync_changes");
  await test.client.execute("delete from sync_conflicts");
  await test.client.execute(
    "update sync_state set remote_user_id = null, last_revision = 0, last_synced_at = null, bootstrapped = 0, applying = 0 where id = 1",
  );
});

afterEach(async () => {
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_SYNC_USER_NAME;
  delete process.env.MASAR_SYNC_USER_EMAIL;
  delete process.env.MASAR_LOCAL_DB_URL;
});

async function request(path: string, init: RequestInit = {}) {
  return app.request(`http://localhost${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function makeBoard(name = "Sync routes board") {
  const board = await createBoard({ name }, LOCAL_USER_ID, test.db);
  const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
  return { board, detail };
}

describe("sync route workspace scoping", () => {
  it.each([
    ["POST", "/api/sync/prepare", { remoteUserId: "remote-user-a" }],
    ["POST", "/api/sync/apply", { nextRevision: 1, changes: [] }],
    ["POST", "/api/sync/ack", { throughId: 0 }],
    ["GET", "/api/sync/conflicts", undefined],
    ["POST", "/api/sync/conflicts/record", { conflicts: [] }],
    ["POST", "/api/sync/conflicts/c-1/apply-cloud", {}],
    ["POST", "/api/sync/conflicts/c-1/keep-local", { revision: 1 }],
    ["POST", "/api/sync/import-local", undefined],
  ] as const)("refuses %s %s without a sync scope", async (method, path, body) => {
    const response = await request(path, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(409);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("not connected to premium sync"),
    });
  });

  it("rejects a prepare for a different account than the bound workspace", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const response = await request("/api/sync/prepare", {
      method: "POST",
      body: JSON.stringify({ remoteUserId: "remote-user-b" }),
    });
    expect(response.status).toBe(409);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("different premium account"),
    });
  });

  it("accepts prepare, apply and ack when the scope matches", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";

    const prepare = await request("/api/sync/prepare", {
      method: "POST",
      body: JSON.stringify({ remoteUserId: "remote-user-a" }),
    });
    expect(prepare.status).toBe(200);

    const now = Date.now();
    const apply = await request("/api/sync/apply", {
      method: "POST",
      body: JSON.stringify({
        nextRevision: 1,
        changes: [
          {
            entityType: "board",
            entityId: "remote-board-1",
            deleted: false,
            data: {
              id: "remote-board-1",
              name: "Remote board",
              description: null,
              position: 0,
              created_at: now,
              updated_at: now,
            },
            updatedAt: new Date(now).toISOString(),
            revision: 1,
          },
        ],
      }),
    });
    expect(apply.status).toBe(200);

    const ack = await request("/api/sync/ack", {
      method: "POST",
      body: JSON.stringify({ throughId: 1_000_000 }),
    });
    expect(ack.status).toBe(200);

    const [row] = await test.db.select().from(boards).where(eq(boards.id, "remote-board-1"));
    expect(row?.name).toBe("Remote board");
  });

  it("applies a remote task_dependency change through the route", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    await request("/api/sync/prepare", {
      method: "POST",
      body: JSON.stringify({ remoteUserId: "remote-user-a" }),
    });

    // Parent tasks must exist for the edge to apply.
    const { board, detail } = await makeBoard("Dependency apply");
    const first = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "First" },
      LOCAL_USER_ID,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Second" },
      LOCAL_USER_ID,
      test.db,
    );

    const now = Date.now();
    const apply = await request("/api/sync/apply", {
      method: "POST",
      body: JSON.stringify({
        nextRevision: 1,
        changes: [
          {
            entityType: "task_dependency",
            entityId: `${second.id}:${first.id}`,
            deleted: false,
            data: { task_id: second.id, depends_on_task_id: first.id },
            updatedAt: new Date(now).toISOString(),
            revision: 1,
          },
        ],
      }),
    });
    expect(apply.status).toBe(200);

    const edges = await test.db.select().from(taskDependencies);
    expect(edges).toEqual([{ taskId: second.id, dependsOnTaskId: first.id }]);
  });

  it("records, lists, and resolves local sync conflicts", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const prepare = await request("/api/sync/prepare", {
      method: "POST",
      body: JSON.stringify({ remoteUserId: "remote-user-a" }),
    });
    expect(prepare.status).toBe(200);
    const now = Date.now();
    const apply = await request("/api/sync/apply", {
      method: "POST",
      body: JSON.stringify({
        nextRevision: 1,
        changes: [
          {
            entityType: "board",
            entityId: "conflict-board",
            deleted: false,
            data: {
              id: "conflict-board",
              name: "Cloud original",
              description: null,
              position: 0,
              created_at: now,
              updated_at: now,
            },
            updatedAt: new Date(now).toISOString(),
            revision: 1,
          },
        ],
      }),
    });
    expect(apply.status).toBe(200);

    const record = await request("/api/sync/conflicts/record", {
      method: "POST",
      body: JSON.stringify({
        conflicts: [
          {
            id: "conflict-1",
            entityType: "board",
            entityId: "conflict-board",
            incomingDeleted: false,
            incomingData: { id: "conflict-board", name: "Local version" },
            incomingUpdatedAt: new Date(now).toISOString(),
            winningDeleted: false,
            winningData: { id: "conflict-board", name: "Cloud original" },
            winningUpdatedAt: new Date(now + 1_000).toISOString(),
            revision: 1,
            createdAt: new Date(now + 1_000).toISOString(),
          },
        ],
      }),
    });
    expect(record.status).toBe(200);

    const list = await request("/api/sync/conflicts");
    const listed = await json<{ conflicts: Array<{ id: string; entityLabel: string | null }> }>(
      list,
    );
    expect(listed.conflicts).toHaveLength(1);
    expect(listed.conflicts[0]).toMatchObject({ id: "conflict-1" });

    const resolved = await request("/api/sync/conflicts/conflict-1/apply-cloud", {
      method: "POST",
      body: JSON.stringify({
        current: {
          deleted: false,
          data: {
            id: "conflict-board",
            name: "Cloud resolved",
            description: null,
            position: 0,
            created_at: now,
            updated_at: now + 2_000,
          },
          updatedAt: new Date(now + 2_000).toISOString(),
          revision: 2,
        },
      }),
    });
    expect(resolved.status).toBe(200);

    const [row] = await test.db.select().from(boards).where(eq(boards.id, "conflict-board"));
    expect(row?.name).toBe("Cloud resolved");
    expect(await json<{ conflicts: unknown[] }>(await request("/api/sync/conflicts"))).toEqual({
      conflicts: [],
    });
  });

  it("records more than a hundred conflicts in one local call", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    await request("/api/sync/prepare", {
      method: "POST",
      body: JSON.stringify({ remoteUserId: "remote-user-a" }),
    });
    const now = new Date().toISOString();
    const conflicts = Array.from({ length: 120 }, (_, index) => ({
      id: `bulk-conflict-${index}`,
      entityType: "project",
      entityId: `bulk-project-${index}`,
      incomingDeleted: false,
      incomingData: { id: `bulk-project-${index}`, name: `Local ${index}` },
      incomingUpdatedAt: now,
      winningDeleted: false,
      winningData: { id: `bulk-project-${index}`, name: `Cloud ${index}` },
      winningUpdatedAt: now,
      revision: index + 1,
      createdAt: now,
    }));

    const recorded = await request("/api/sync/conflicts/record", {
      method: "POST",
      body: JSON.stringify({ conflicts }),
    });
    expect(recorded.status).toBe(200);

    const list = await json<{ conflicts: unknown[] }>(await request("/api/sync/conflicts"));
    expect(list.conflicts).toHaveLength(120);
  });

  it("reports the premium account through /api/me in sync mode", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    process.env.MASAR_SYNC_USER_NAME = "Premium Person";
    process.env.MASAR_SYNC_USER_EMAIL = "premium@example.test";

    const response = await request("/api/me");
    expect(response.status).toBe(200);
    expect(await json<{ user: { name: string; email: string } }>(response)).toMatchObject({
      user: { name: "Premium Person", email: "premium@example.test" },
    });

    delete process.env.MASAR_SYNC_SCOPE;
    delete process.env.MASAR_SYNC_USER_NAME;
    delete process.env.MASAR_SYNC_USER_EMAIL;
    const local = await request("/api/me");
    expect(await json<{ user: { name: string } }>(local)).toMatchObject({
      user: { name: "Local workspace" },
    });
  });
});

describe("import local workspace", () => {
  it("copies the local workspace into the sync mirror without touching the source", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";

    const source = await createTestDatabase();
    try {
      const timestamp = 1_700_000_000_000;
      await source.client.execute({
        sql: `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
               VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, ?, ?)`,
        args: [timestamp, timestamp],
      });
      await source.client.batch(
        [
          `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at)
             VALUES ('local-project-1', 'local-user', 'Local project', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO folders (id, owner_id, project_id, parent_id, name, position, created_at, updated_at)
             VALUES ('local-folder-root', 'local-user', 'local-project-1', NULL, 'Marketing', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO folders (id, owner_id, project_id, parent_id, name, position, created_at, updated_at)
             VALUES ('local-folder-child', 'local-user', 'local-project-1', 'local-folder-root', 'Q3', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO boards (id, owner_id, project_id, folder_id, name, description, position, created_at, updated_at)
             VALUES ('local-board-1', 'local-user', 'local-project-1', 'local-folder-child', 'Local board', NULL, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
             VALUES ('local-column-1', 'local-board-1', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at)
             VALUES ('local-task-1', 'local-board-1', 'local-column-1', 'Local task', 'high', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO comments (id, task_id, author, body, deleted, edited, created_at, updated_at)
             VALUES ('local-comment-1', 'local-task-1', 'You', 'Already edited', 0, 1, ${timestamp}, ${timestamp + 1})`,
        ],
        "write",
      );
      process.env.MASAR_LOCAL_DB_URL = source.url;

      const response = await request("/api/sync/import-local", {
        method: "POST",
      });
      expect(response.status).toBe(201);
      expect(
        await json<{
          boards: number;
          tasks: number;
          dependencies: number;
          codesAdjusted: number;
        }>(response),
      ).toEqual({
        boards: 1,
        tasks: 1,
        dependencies: 0,
        codesAdjusted: 1,
      });

      const [project] = await test.db
        .select()
        .from(projects)
        .where(eq(projects.id, "local-project-1"));
      expect(project?.ownerId).toBe(LOCAL_USER_ID);

      const importedFolders = await test.db.select().from(folders);
      expect(
        importedFolders
          .map((folder) => ({ id: folder.id, parentId: folder.parentId }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      ).toEqual([
        { id: "local-folder-child", parentId: "local-folder-root" },
        { id: "local-folder-root", parentId: null },
      ]);

      const [board] = await test.db.select().from(boards).where(eq(boards.id, "local-board-1"));
      expect(board?.ownerId).toBe(LOCAL_USER_ID);
      expect(board?.projectId).toBe("local-project-1");
      expect(board?.folderId).toBe("local-folder-child");

      const [column] = await test.db.select().from(columns).where(eq(columns.id, "local-column-1"));
      expect(column?.boardId).toBe("local-board-1");

      const [task] = await test.db.select().from(tasks).where(eq(tasks.id, "local-task-1"));
      expect(task?.title).toBe("Local task");
      const [comment] = await test.db
        .select()
        .from(comments)
        .where(eq(comments.id, "local-comment-1"));
      expect(comment?.edited).toBe(true);

      // The triggers queue the imported rows for the next sync push.
      const pending = await listPendingChanges(0, 500);
      expect(
        pending.some(
          (change) => change.entityType === "board" && change.entityId === "local-board-1",
        ),
      ).toBe(true);
      expect(
        pending
          .filter((change) => change.entityType === "folder")
          .map((change) => change.entityId)
          .sort(),
      ).toEqual(["local-folder-child", "local-folder-root"]);
      expect(
        pending.find(
          (change) => change.entityType === "comment" && change.entityId === "local-comment-1",
        )?.data,
      ).toMatchObject({ deleted: false, edited: true });

      const [sourceBoard] = await source.db
        .select()
        .from(boards)
        .where(eq(boards.id, "local-board-1"));
      expect(sourceBoard?.ownerId).toBe("local-user");

      const again = await request("/api/sync/import-local", { method: "POST" });
      expect(again.status).toBe(201);
      expect(await json<{ boards: number }>(again)).toMatchObject({ boards: 1 });
      expect(await test.db.select().from(boards)).toHaveLength(1);
    } finally {
      await source.close();
    }
  });

  it("refuses to import without a local database url", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const withoutSource = await request("/api/sync/import-local", {
      method: "POST",
    });
    expect(withoutSource.status).toBe(409);
  });

  it("imports dependency edges when both tasks exist and reports the count", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";

    const source = await createTestDatabase();
    try {
      const timestamp = 1_700_000_000_000;
      await source.client.execute({
        sql: `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
               VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, ?, ?)`,
        args: [timestamp, timestamp],
      });
      await source.client.batch(
        [
          `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at)
             VALUES ('local-project-1', 'local-user', 'Local project', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO boards (id, owner_id, project_id, name, position, created_at, updated_at)
             VALUES ('local-board-1', 'local-user', 'local-project-1', 'Local board', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
             VALUES ('local-column-1', 'local-board-1', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at) VALUES
             ('local-task-1', 'local-board-1', 'local-column-1', 'First', 'none', 0, ${timestamp}, ${timestamp}),
             ('local-task-2', 'local-board-1', 'local-column-1', 'Second', 'none', 1, ${timestamp}, ${timestamp})`,
          `INSERT INTO task_dependencies (task_id, depends_on_task_id)
             VALUES ('local-task-2', 'local-task-1')`,
        ],
        "write",
      );
      process.env.MASAR_LOCAL_DB_URL = source.url;

      const response = await request("/api/sync/import-local", { method: "POST" });
      expect(response.status).toBe(201);
      expect(
        await json<{
          boards: number;
          tasks: number;
          dependencies: number;
          codesAdjusted: number;
        }>(response),
      ).toEqual({ boards: 1, tasks: 2, dependencies: 1, codesAdjusted: 2 });

      expect(await test.db.select().from(taskDependencies)).toEqual([
        { taskId: "local-task-2", dependsOnTaskId: "local-task-1" },
      ]);

      // Imported edges queue into the outbox for the next push.
      const pending = await listPendingChanges(0, 500);
      expect(
        pending.some(
          (change) =>
            change.entityType === "task_dependency" &&
            change.entityId === "local-task-2:local-task-1",
        ),
      ).toBe(true);

      // A repeated import is a no-op and never duplicates edges.
      const again = await request("/api/sync/import-local", { method: "POST" });
      expect(again.status).toBe(201);
      expect(await test.db.select().from(taskDependencies)).toHaveLength(1);
    } finally {
      await source.close();
    }
  });

  it("skips dangling dependency edges instead of failing the import", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";

    const source = await createTestDatabase();
    try {
      const timestamp = 1_700_000_000_000;
      await source.client.execute({
        sql: `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
               VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, ?, ?)`,
        args: [timestamp, timestamp],
      });
      await source.client.batch(
        [
          `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at)
             VALUES ('local-project-1', 'local-user', 'Local project', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO boards (id, owner_id, project_id, name, position, created_at, updated_at)
             VALUES ('local-board-1', 'local-user', 'local-project-1', 'Local board', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
             VALUES ('local-column-1', 'local-board-1', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at) VALUES
             ('local-task-1', 'local-board-1', 'local-column-1', 'First', 'none', 0, ${timestamp}, ${timestamp})`,
        ],
        "write",
      );
      await source.client.execute("PRAGMA foreign_keys = OFF");
      await source.client.execute(
        `INSERT INTO task_dependencies (task_id, depends_on_task_id)
           VALUES ('local-task-1', 'missing-task')`,
      );
      await source.client.execute("PRAGMA foreign_keys = ON");
      process.env.MASAR_LOCAL_DB_URL = source.url;

      const response = await request("/api/sync/import-local", { method: "POST" });
      expect(response.status).toBe(201);
      expect(
        await json<{
          boards: number;
          tasks: number;
          dependencies: number;
          codesAdjusted: number;
        }>(response),
      ).toEqual({ boards: 1, tasks: 1, dependencies: 0, codesAdjusted: 1 });
      expect(await test.db.select().from(taskDependencies)).toEqual([]);
    } finally {
      await source.close();
    }
  });

  it("skips imported edges that would create a cycle in the target graph", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";

    const source = await createTestDatabase();
    try {
      const timestamp = 1_700_000_000_000;
      await source.client.execute({
        sql: `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
               VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, ?, ?)`,
        args: [timestamp, timestamp],
      });
      await source.client.batch(
        [
          `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at)
             VALUES ('local-project-1', 'local-user', 'Local project', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO boards (id, owner_id, project_id, name, position, created_at, updated_at)
             VALUES ('local-board-1', 'local-user', 'local-project-1', 'Local board', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
             VALUES ('local-column-1', 'local-board-1', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO tasks (id, board_id, column_id, title, priority, position, created_at, updated_at) VALUES
             ('local-task-1', 'local-board-1', 'local-column-1', 'First', 'none', 0, ${timestamp}, ${timestamp}),
             ('local-task-2', 'local-board-1', 'local-column-1', 'Second', 'none', 1, ${timestamp}, ${timestamp})`,
          // A corrupt/legacy source may contain a cycle; import keeps one edge
          // and rejects the edge that would close the cycle in the target.
          `INSERT INTO task_dependencies (task_id, depends_on_task_id) VALUES
             ('local-task-1', 'local-task-2'),
             ('local-task-2', 'local-task-1')`,
        ],
        "write",
      );
      process.env.MASAR_LOCAL_DB_URL = source.url;

      const response = await request("/api/sync/import-local", { method: "POST" });
      expect(response.status).toBe(201);
      expect(
        await json<{
          boards: number;
          tasks: number;
          dependencies: number;
          codesAdjusted: number;
        }>(response),
      ).toEqual({ boards: 1, tasks: 2, dependencies: 1, codesAdjusted: 2 });
      expect(await test.db.select().from(taskDependencies)).toEqual([
        { taskId: "local-task-1", dependsOnTaskId: "local-task-2" },
      ]);
    } finally {
      await source.close();
    }
  });

  it("extends colliding incoming task codes without re-coding existing mirror tasks", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const timestamp = 1_700_000_000_000;
    const collidingId = "00000000-0000-4000-8000-000000047226";
    const collidingCode = deriveTaskCode(collidingId, 6);

    await test.client.batch(
      [
        `INSERT INTO projects (id, name, position, archived, created_at, updated_at)
           VALUES ('mirror-project', 'Mirror project', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO boards (id, project_id, type, name, position, created_at, updated_at)
           VALUES ('mirror-board', 'mirror-project', 'kanban', 'Mirror board', 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
           VALUES ('mirror-column', 'mirror-board', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
        `INSERT INTO tasks (id, code, board_id, column_id, title, priority, position, created_at, updated_at)
           VALUES ('mirror-task', '${collidingCode}', 'mirror-board', 'mirror-column', 'Existing', 'none', 0, ${timestamp}, ${timestamp})`,
      ],
      "write",
    );

    const source = await createTestDatabase();
    try {
      await source.client.batch(
        [
          `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
             VALUES ('local-user', 'Local workspace', 'local@masar.app', 1, ${timestamp}, ${timestamp})`,
          `INSERT INTO projects (id, owner_id, name, position, created_at, updated_at)
             VALUES ('local-project-1', 'local-user', 'Local project', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO boards (id, owner_id, project_id, name, position, created_at, updated_at)
             VALUES ('local-board-1', 'local-user', 'local-project-1', 'Local board', 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO columns (id, board_id, name, position, is_done, created_at, updated_at)
             VALUES ('local-column-1', 'local-board-1', 'To Do', 0, 0, ${timestamp}, ${timestamp})`,
          `INSERT INTO tasks (id, code, board_id, column_id, title, priority, position, created_at, updated_at) VALUES
             ('${collidingId}', '${collidingCode}', 'local-board-1', 'local-column-1', 'Colliding', 'none', 0, ${timestamp}, ${timestamp}),
             ('local-task-free', 'ABC123', 'local-board-1', 'local-column-1', 'Free code', 'none', 1, ${timestamp}, ${timestamp})`,
        ],
        "write",
      );
      process.env.MASAR_LOCAL_DB_URL = source.url;

      const response = await request("/api/sync/import-local", { method: "POST" });
      expect(response.status).toBe(201);
      expect(
        await json<{
          boards: number;
          tasks: number;
          dependencies: number;
          codesAdjusted: number;
        }>(response),
      ).toEqual({ boards: 1, tasks: 2, dependencies: 0, codesAdjusted: 1 });

      const imported = await test.client.execute({
        sql: "select id, code from tasks where id in ('mirror-task', ?, 'local-task-free') order by id",
        args: [collidingId],
      });
      const byId = new Map(imported.rows.map((row) => [String(row.id), String(row.code)]));
      // Existing mirror task keeps its identifier.
      expect(byId.get("mirror-task")).toBe(collidingCode);
      // Incoming collision is deterministically extended past the taken code.
      expect(byId.get(collidingId)).toBe(deriveTaskCode(collidingId, 9));
      // Non-colliding incoming code is preserved verbatim.
      expect(byId.get("local-task-free")).toBe("ABC123");

      const again = await request("/api/sync/import-local", { method: "POST" });
      expect(again.status).toBe(201);
      expect(await json<{ tasks: number; codesAdjusted: number }>(again)).toMatchObject({
        tasks: 2,
        codesAdjusted: 0,
      });
    } finally {
      await source.close();
    }
  });
});
