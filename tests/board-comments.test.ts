import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment, listBoardComments, updateComment } from "@/lib/server/comments";
import { createProject } from "@/lib/server/projects";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string; name: string; email: string };

const ME = "premium-user-123";

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db);
});

afterEach(async () => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  await test.client.execute("delete from comments");
});

async function seedProject() {
  return createProject({ name: "Board comments" }, owner.id, test.db);
}

describe("whiteboard and note comments", () => {
  it("creates and lists comments on a whiteboard", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const project = await seedProject();
    const whiteboard = await createBoard(
      { name: "Sketch", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );

    const comment = await createComment(
      { whiteboardId: whiteboard.id },
      { body: "On the canvas" },
      owner.id,
      test.db,
    );

    expect(comment).toMatchObject({
      whiteboardId: whiteboard.id,
      taskId: null,
      noteId: null,
      authorId: ME,
    });
    const listed = await listBoardComments(whiteboard.id, "whiteboard", owner.id, test.db);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ body: "On the canvas" });
  });

  it("creates and lists comments on a note", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const project = await seedProject();
    const note = await createBoard(
      { name: "Doc", type: "note", projectId: project.id },
      owner.id,
      test.db,
    );

    const comment = await createComment(
      { noteId: note.id },
      { body: "On the note" },
      owner.id,
      test.db,
    );

    expect(comment).toMatchObject({ noteId: note.id, taskId: null, whiteboardId: null });
    const listed = await listBoardComments(note.id, "note", owner.id, test.db);
    expect(listed).toHaveLength(1);
  });

  it("keeps whiteboard and note comment lists separate", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const project = await seedProject();
    const whiteboard = await createBoard(
      { name: "Sketch", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );
    const note = await createBoard(
      { name: "Doc", type: "note", projectId: project.id },
      owner.id,
      test.db,
    );

    await createComment({ whiteboardId: whiteboard.id }, { body: "Canvas" }, owner.id, test.db);
    await createComment({ noteId: note.id }, { body: "Doc" }, owner.id, test.db);

    expect(await listBoardComments(whiteboard.id, "whiteboard", owner.id, test.db)).toHaveLength(1);
    expect(await listBoardComments(note.id, "note", owner.id, test.db)).toHaveLength(1);
  });

  it("edits a whiteboard comment through the shared update path", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const project = await seedProject();
    const whiteboard = await createBoard(
      { name: "Sketch", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );
    const comment = await createComment(
      { whiteboardId: whiteboard.id },
      { body: "Draft" },
      owner.id,
      test.db,
    );

    const updated = await updateComment(comment.id, { body: "Revised" }, owner.id, test.db);
    expect(updated.body).toBe("Revised");
  });

  it("rejects comments on kanban spaces", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const project = await seedProject();
    const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
    await createColumn(board.id, { name: "To do" }, owner.id, test.db);

    await expect(
      createComment({ whiteboardId: board.id }, { body: "Nope" }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects replies whose parent targets different content", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const project = await seedProject();
    const whiteboard = await createBoard(
      { name: "Sketch", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );
    const note = await createBoard(
      { name: "Doc", type: "note", projectId: project.id },
      owner.id,
      test.db,
    );
    const parent = await createComment(
      { whiteboardId: whiteboard.id },
      { body: "Canvas parent" },
      owner.id,
      test.db,
    );

    await expect(
      createComment(
        { noteId: note.id },
        { body: "Misplaced", parentId: parent.id },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
