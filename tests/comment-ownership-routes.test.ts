import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { getDb } from "@/db";
import { comments, projectMemberships } from "@/db/schema";
import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment } from "@/lib/server/comments";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { createProject } from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
import { createLocalApp } from "@/server/app";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const ALICE = "alice-user";
const BOB = "bob-user";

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

afterEach(async () => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  await test.client.execute("delete from project_memberships");
  await test.client.execute("delete from comments");
});

function actAs(userId: string) {
  process.env.MASAR_SYNC_USER_ID = userId;
  process.env.MASAR_SYNC_USER_NAME = userId;
}

async function seedTaskWithOwner(ownerUserId: string) {
  const owner = await getLocalUser();
  const project = await createProject({ name: "Shared comments" }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  const task = await createTask(
    board.id,
    { columnId: column.id, title: "Comment target" },
    owner.id,
    test.db,
  );
  await test.db.insert(projectMemberships).values({
    projectId: project.id,
    userId: ownerUserId,
    role: "owner",
    name: "Project Owner",
    email: "owner@example.test",
    joinedAt: new Date(),
  });
  return task;
}

function request(path: string, method: string, body?: unknown) {
  return app.request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("comment ownership API enforcement", () => {
  it("rejects direct edit and delete attempts by another user even as project owner", async () => {
    actAs(ALICE);
    const task = await seedTaskWithOwner(BOB);
    const comment = await createComment(
      { taskId: task.id },
      { body: "Alice's comment" },
      LOCAL_USER_ID,
      test.db,
    );

    actAs(BOB);
    const edit = await request(`/api/comments/${comment.id}`, "PATCH", { body: "Hijacked" });
    expect(edit.status).toBe(403);

    const remove = await request(`/api/comments/${comment.id}`, "DELETE");
    expect(remove.status).toBe(403);

    const [row] = await test.db.select().from(comments).where(eq(comments.id, comment.id));
    expect(row).toMatchObject({ body: "Alice's comment" });
  });

  it("denies mutating an unattributed legacy comment in a shared project", async () => {
    const task = await seedTaskWithOwner(BOB);
    const now = new Date();
    await test.db.insert(comments).values({
      id: "legacy-shared",
      taskId: task.id,
      author: "Old Author",
      authorId: null,
      body: "Legacy body",
      deleted: false,
      createdAt: now,
      updatedAt: now,
    });

    actAs(BOB);
    const edit = await request("/api/comments/legacy-shared", "PATCH", {
      body: "Hijacked",
    });
    expect(edit.status).toBe(403);

    const remove = await request("/api/comments/legacy-shared", "DELETE");
    expect(remove.status).toBe(403);

    const [row] = await test.db.select().from(comments).where(eq(comments.id, "legacy-shared"));
    expect(row).toMatchObject({ body: "Legacy body" });
  });

  it("ignores a client-supplied author id and uses the authenticated user", async () => {
    const task = await seedTaskWithOwner(BOB);
    actAs(BOB);
    const created = await request(`/api/tasks/${task.id}/comments`, "POST", {
      body: "Server-stamped author",
      authorId: ALICE,
      author: "Spoofed Name",
    });
    expect(created.status).toBe(201);
    const { comment } = (await created.json()) as {
      comment: { id: string; authorId: string };
    };
    expect(comment.authorId).toBe(BOB);

    actAs(ALICE);
    const edit = await request(`/api/comments/${comment.id}`, "PATCH", {
      body: "Hijacked",
    });
    expect(edit.status).toBe(403);
    const [row] = await test.db.select().from(comments).where(eq(comments.id, comment.id));
    expect(row).toMatchObject({ body: "Server-stamped author" });
  });
});
