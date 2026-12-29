import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { comments, projectMemberships } from "@/db/schema";
import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import {
  createComment,
  deleteComment,
  DELETED_COMMENT_BODY,
  listComments,
  updateComment,
} from "@/lib/server/comments";
import { createProject } from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string; name: string; email: string };

const ME = "premium-user-123";
const OTHER = "other-user-456";

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db);
});

afterEach(async () => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  await test.client.execute("delete from comments");
});

async function seedTask() {
  const project = await createProject({ name: "Moderation" }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  return createTask(board.id, { columnId: column.id, title: "Moderate me" }, owner.id, test.db);
}

async function insertComment(
  taskId: string,
  overrides: Partial<typeof comments.$inferInsert> = {},
) {
  const now = new Date();
  await test.db.insert(comments).values({
    id: `comment-${Math.random().toString(36).slice(2)}`,
    taskId,
    author: "Someone",
    body: "A stored comment",
    deleted: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

describe("comment permissions", () => {
  it("flags own comments as editable and deletable", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const task = await seedTask();

    const comment = await createComment({ taskId: task.id }, { body: "Mine" }, owner.id, test.db);
    const [listed] = await listComments(task.id, owner.id, test.db);

    expect(comment.canEdit).toBe(true);
    expect(comment.canDelete).toBe(true);
    expect(listed).toMatchObject({ canEdit: true, canDelete: true });
  });

  it("treats legacy comments without an author id as the owner's own", async () => {
    const task = await seedTask();
    await insertComment(task.id, { id: "legacy", authorId: null, author: "Ada" });

    const [listed] = await listComments(task.id, owner.id, test.db);
    expect(listed).toMatchObject({ authorId: null, canEdit: true, canDelete: true });
  });

  it("flags another author's comment as owner-deletable but not editable", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    await insertComment(task.id, { id: "foreign", authorId: OTHER, author: "Someone Else" });

    const [listed] = await listComments(task.id, owner.id, test.db);
    expect(listed).toMatchObject({ canEdit: false, canDelete: true });
  });
});

describe("editing comments", () => {
  it("lets the author edit their own comment", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const task = await seedTask();
    const comment = await createComment({ taskId: task.id }, { body: "Draft" }, owner.id, test.db);

    const updated = await updateComment(comment.id, { body: "Revised" }, owner.id, test.db);

    expect(updated).toMatchObject({ id: comment.id, body: "Revised", canEdit: true });
    const [listed] = await listComments(task.id, owner.id, test.db);
    expect(listed).toMatchObject({ body: "Revised" });
  });

  it("rejects editing another author's comment", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    await insertComment(task.id, { id: "foreign", authorId: OTHER });

    await expect(
      updateComment("foreign", { body: "Hijacked" }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("deleting comments", () => {
  it("hard-deletes a leaf comment", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    const comment = await createComment({ taskId: task.id }, { body: "Leaf" }, owner.id, test.db);

    const result = await deleteComment(comment.id, owner.id, test.db);

    expect(result).toMatchObject({ softDeleted: false });
    const [row] = await test.db.select().from(comments).where(eq(comments.id, comment.id));
    expect(row).toBeUndefined();
  });

  it("soft-deletes a parent comment and preserves its replies", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    const parent = await createComment({ taskId: task.id }, { body: "Parent" }, owner.id, test.db);
    const reply = await createComment(
      { taskId: task.id },
      { body: "Reply", parentId: parent.id },
      owner.id,
      test.db,
    );

    const result = await deleteComment(parent.id, owner.id, test.db);

    expect(result).toMatchObject({ softDeleted: true });
    const rows = await test.db.select().from(comments).where(eq(comments.taskId, task.id));
    expect(rows).toHaveLength(2);
    const parentRow = rows.find((row) => row.id === parent.id);
    expect(parentRow).toMatchObject({ deleted: true, body: DELETED_COMMENT_BODY });
    const replyRow = rows.find((row) => row.id === reply.id);
    expect(replyRow).toMatchObject({ deleted: false, parentId: parent.id, body: "Reply" });

    await deleteComment(reply.id, owner.id, test.db);
    const afterReply = await test.db.select().from(comments).where(eq(comments.id, reply.id));
    expect(afterReply).toHaveLength(0);
  });

  it("lets the owner delete another author's comment", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    await insertComment(task.id, { id: "foreign", authorId: OTHER });

    await deleteComment("foreign", owner.id, test.db);

    const [row] = await test.db.select().from(comments).where(eq(comments.id, "foreign"));
    expect(row).toBeUndefined();
  });

  it("rejects deleting when neither author nor owner", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const task = await seedTask();
    await insertComment(task.id, { id: "foreign", authorId: OTHER });
    // Simulate a non-owner caller: reads are scoped to ownerId, so an owner
    // that does not own the board gets a 404 before any permission logic.
    await expect(deleteComment("foreign", "someone-else", test.db)).rejects.toMatchObject({
      status: 404,
    });
  });
});

/**
 * Shared-project scenarios: the workspace user is a member of a project the
 * premium API shares with them. Their cached membership role decides comment
 * moderation — authors may always act on their own comments, but only the
 * project owner may delete another author's comment.
 */
async function seedSharedTask(role: "owner" | "editor" | "viewer") {
  process.env.MASAR_SYNC_USER_ID = ME;
  process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
  const project = await createProject({ name: `Shared ${role}` }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  const task = await createTask(
    board.id,
    { columnId: column.id, title: "Shared" },
    owner.id,
    test.db,
  );
  await test.db.insert(projectMemberships).values({
    projectId: project.id,
    userId: ME,
    role,
    name: "Ada Lovelace",
    email: "ada@example.com",
    joinedAt: new Date(),
  });
  return task;
}

describe("comment moderation in shared projects", () => {
  afterEach(async () => {
    await test.client.execute("delete from project_memberships");
  });

  it("a member can act on their own comments but not delete another author's", async () => {
    const task = await seedSharedTask("editor");
    const own = await createComment({ taskId: task.id }, { body: "Mine" }, owner.id, test.db);
    await insertComment(task.id, { id: "foreign", authorId: OTHER, author: "Someone Else" });

    const [listedOwn, listedForeign] = (await listComments(task.id, owner.id, test.db)).sort(
      (a, _b) => (a.id === own.id ? -1 : 1),
    );
    expect(listedOwn).toMatchObject({ canEdit: true, canDelete: true });
    expect(listedForeign).toMatchObject({ canEdit: false, canDelete: false });

    await expect(deleteComment("foreign", owner.id, test.db)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("a viewer can comment and moderate their own comments only", async () => {
    const task = await seedSharedTask("viewer");
    const own = await createComment({ taskId: task.id }, { body: "Mine" }, owner.id, test.db);
    await insertComment(task.id, { id: "foreign", authorId: OTHER, author: "Someone Else" });

    const listed = await listComments(task.id, owner.id, test.db);
    const listedOwn = listed.find((row) => row.id === own.id);
    const listedForeign = listed.find((row) => row.id === "foreign");
    expect(listedOwn).toMatchObject({ canEdit: true, canDelete: true });
    expect(listedForeign).toMatchObject({ canEdit: false, canDelete: false });

    await expect(
      updateComment("foreign", { body: "Hijacked" }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("a project owner member may delete any comment", async () => {
    const task = await seedSharedTask("owner");
    await insertComment(task.id, { id: "foreign", authorId: OTHER, author: "Someone Else" });

    const [listed] = await listComments(task.id, owner.id, test.db);
    expect(listed).toMatchObject({ canEdit: false, canDelete: true });

    await deleteComment("foreign", owner.id, test.db);
    const [row] = await test.db.select().from(comments).where(eq(comments.id, "foreign"));
    expect(row).toBeUndefined();
  });
});

describe("edited flag", () => {
  it("turns on after an edit and stays off for untouched comments", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const task = await seedTask();
    const comment = await createComment({ taskId: task.id }, { body: "Draft" }, owner.id, test.db);
    expect(comment.edited).toBe(false);

    const updated = await updateComment(comment.id, { body: "Revised" }, owner.id, test.db);
    expect(updated.edited).toBe(true);

    const [listed] = await listComments(task.id, owner.id, test.db);
    expect(listed).toMatchObject({ body: "Revised", edited: true });
  });

  it("never flags a soft-deleted parent as edited", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const task = await seedTask();
    const parent = await createComment({ taskId: task.id }, { body: "Parent" }, owner.id, test.db);
    await createComment(
      { taskId: task.id },
      { body: "Reply", parentId: parent.id },
      owner.id,
      test.db,
    );

    const result = await deleteComment(parent.id, owner.id, test.db);

    expect(result.softDeleted).toBe(true);
    expect(result.comment).toMatchObject({ deleted: true, edited: false });
  });
});
