import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment, listComments } from "@/lib/server/comments";
import { createProject } from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string; name: string; email: string };

const PREMIUM_USER_ID = "premium-user-123";
const PREMIUM_USER_NAME = "Ada Lovelace";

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
  const project = await createProject({ name: "Identity" }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  return createTask(board.id, { columnId: column.id, title: "Track identity" }, owner.id, test.db);
}

describe("comment author identity", () => {
  it("stamps the premium account as author when serving a sync mirror", async () => {
    process.env.MASAR_SYNC_USER_ID = PREMIUM_USER_ID;
    process.env.MASAR_SYNC_USER_NAME = PREMIUM_USER_NAME;
    const task = await seedTask();

    const comment = await createComment(
      { taskId: task.id },
      { body: "Hello from premium" },
      owner.id,
      test.db,
    );

    expect(comment.authorId).toBe(PREMIUM_USER_ID);
    expect(comment.author).toBe(PREMIUM_USER_NAME);
  });

  it("keeps the legacy local behaviour without a sync identity", async () => {
    const task = await seedTask();

    const comment = await createComment(
      { taskId: task.id },
      { body: "Offline hello" },
      owner.id,
      test.db,
    );

    expect(comment.authorId).toBeNull();
    expect(comment.author).toBe("You");
  });

  it("serializes identity, thread and target fields", async () => {
    process.env.MASAR_SYNC_USER_ID = PREMIUM_USER_ID;
    process.env.MASAR_SYNC_USER_NAME = PREMIUM_USER_NAME;
    const task = await seedTask();

    const parent = await createComment({ taskId: task.id }, { body: "Parent" }, owner.id, test.db);
    await createComment(
      { taskId: task.id },
      { body: "Reply", parentId: parent.id },
      owner.id,
      test.db,
    );

    const replies = await listComments(task.id, owner.id, test.db);
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({
      parentId: null,
      taskId: task.id,
      whiteboardId: null,
      noteId: null,
      deleted: false,
    });
    expect(replies[1]).toMatchObject({ parentId: parent.id, authorId: PREMIUM_USER_ID });
  });

  it("rejects a reply whose parent belongs to a different task", async () => {
    const firstTask = await seedTask();
    const secondTask = await seedTask();
    const foreignParent = await createComment(
      { taskId: secondTask.id },
      { body: "On the other task" },
      owner.id,
      test.db,
    );

    await expect(
      createComment(
        { taskId: firstTask.id },
        { body: "Misplaced reply", parentId: foreignParent.id },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("normalizes replies to replies onto the canonical root", async () => {
    process.env.MASAR_SYNC_USER_ID = PREMIUM_USER_ID;
    process.env.MASAR_SYNC_USER_NAME = PREMIUM_USER_NAME;
    const task = await seedTask();

    const root = await createComment({ taskId: task.id }, { body: "Root" }, owner.id, test.db);
    const first = await createComment(
      { taskId: task.id },
      { body: "First level", parentId: root.id },
      owner.id,
      test.db,
    );
    const second = await createComment(
      { taskId: task.id },
      { body: "Second level", parentId: first.id },
      owner.id,
      test.db,
    );
    const third = await createComment(
      { taskId: task.id },
      { body: "Third level", parentId: second.id },
      owner.id,
      test.db,
    );

    const listed = await listComments(task.id, owner.id, test.db);
    expect(listed).toHaveLength(4);
    expect(listed.find((row) => row.id === first.id)).toMatchObject({ parentId: root.id });
    expect(listed.find((row) => row.id === second.id)).toMatchObject({ parentId: root.id });
    expect(listed.find((row) => row.id === third.id)).toMatchObject({ parentId: root.id });
  });
});
