import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { boards, projects, taskDrafts, tasks } from "@/db/schema";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { LOCAL_USER_ID } from "@/lib/server/desktop";
import { assignTaskCodeForCreate } from "@/lib/server/task-code-assignment";
import { deriveTaskCode } from "@/lib/server/task-codes";
import { publishTaskDraft, saveTaskDraft } from "@/lib/server/task-drafts";
import { createTask, duplicateTask } from "@/lib/server/tasks";
import { createTestDatabase, createTestUser, type TestDatabase } from "./helpers/test-db";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
  await createTestUser(test.db, {
    id: LOCAL_USER_ID,
    name: "Local user",
    email: "local-user@masar.test",
  });
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(projects);
  await test.db.delete(taskDrafts);
});

async function makeBoard(name = "Identifier board") {
  const board = await createBoard({ name }, LOCAL_USER_ID, test.db);
  const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
  return { board, detail };
}

async function taskRow(taskId: string) {
  const [row] = await test.db.select().from(tasks).where(eq(tasks.id, taskId));
  return row;
}

describe("task code assignment at creation", () => {
  it("assigns the derived code to a created task", async () => {
    const { board, detail } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Identified task" },
      LOCAL_USER_ID,
      test.db,
    );

    const row = await taskRow(task.id);
    expect(row?.code).toBe(deriveTaskCode(task.id));
    expect(row?.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
  });

  it("gives a duplicated task a fresh code derived from its new id", async () => {
    const { board, detail } = await makeBoard();
    const source = await createTask(
      board.id,
      { columnId: detail.columns[0]!.id, title: "Original" },
      LOCAL_USER_ID,
      test.db,
    );
    const copy = await duplicateTask(source.id, LOCAL_USER_ID, test.db);

    const copyRow = await taskRow(copy.id);
    expect(copyRow?.code).toBe(deriveTaskCode(copy.id));
    expect(copyRow?.code).not.toBe(deriveTaskCode(source.id));
  });

  it("assigns a code when a draft is published", async () => {
    const { board, detail } = await makeBoard();
    const input = { columnId: detail.columns[0]!.id, title: "From draft" };
    await saveTaskDraft(board.id, input, LOCAL_USER_ID, test.db);
    const published = await publishTaskDraft(board.id, input, LOCAL_USER_ID, test.db);

    const row = await taskRow(published.id);
    expect(row?.code).toBe(deriveTaskCode(published.id));
  });

  it("re-codes the existing task when the newcomer has the smaller UUID (canonical pair)", async () => {
    const { board, detail } = await makeBoard();
    const columnId = detail.columns[0]!.id;
    await test.db.insert(tasks).values({
      id: "task-b",
      code: "K7F291",
      boardId: board.id,
      columnId,
      title: "B",
      position: 0,
    });
    const derive = (id: string, length = 6) => {
      if (length === 6) return "K7F291";
      return `K7F291${id.toUpperCase().repeat(length)}`.slice(0, length);
    };

    const assigned = await test.db.transaction(async (tx) => {
      const code = await assignTaskCodeForCreate(tx, "task-a", derive);
      await tx
        .insert(tasks)
        .values({ id: "task-a", code, boardId: board.id, columnId, title: "A", position: 1 });
      return code;
    });

    expect(assigned).toBe("K7F291");
    expect((await taskRow("task-a"))?.code).toBe("K7F291");
    expect((await taskRow("task-b"))?.code).toBe(derive("task-b", 9));
  });

  it("extends only the newcomer when the newcomer has the larger UUID", async () => {
    const { board, detail } = await makeBoard();
    const columnId = detail.columns[0]!.id;
    await test.db.insert(tasks).values({
      id: "task-a",
      code: "K7F291",
      boardId: board.id,
      columnId,
      title: "A",
      position: 0,
    });
    const derive = (id: string, length = 6) => {
      if (length === 6) return "K7F291";
      return `K7F291${id.toUpperCase().repeat(length)}`.slice(0, length);
    };

    const assigned = await test.db.transaction(async (tx) => {
      const code = await assignTaskCodeForCreate(tx, "task-b", derive);
      await tx
        .insert(tasks)
        .values({ id: "task-b", code, boardId: board.id, columnId, title: "B", position: 1 });
      return code;
    });

    expect(assigned).toBe(derive("task-b", 9));
    expect((await taskRow("task-b"))?.code).toBe(derive("task-b", 9));
    expect((await taskRow("task-a"))?.code).toBe("K7F291");
  });

  it("returns the base derivation without touching anything when no task shares the prefix", async () => {
    const { board, detail } = await makeBoard();
    const columnId = detail.columns[0]!.id;
    await test.db.insert(tasks).values({
      id: "task-other",
      code: "ZZZZZZ",
      boardId: board.id,
      columnId,
      title: "Other",
      position: 0,
    });
    const derive = (id: string, length = 6) => {
      if (length === 6) return "K7F291";
      return `K7F291${id.toUpperCase().repeat(length)}`.slice(0, length);
    };

    const assigned = await test.db.transaction((tx) =>
      assignTaskCodeForCreate(tx, "task-new", derive),
    );

    expect(assigned).toBe("K7F291");
    expect((await taskRow("task-other"))?.code).toBe("ZZZZZZ");
  });

  it("assigns a fresh id per created task across boards and projects", async () => {
    const first = await makeBoard("First");
    const secondBoard = await createBoard({ name: "Second" }, LOCAL_USER_ID, test.db);
    const second = await getBoardDetail(secondBoard.id, LOCAL_USER_ID, test.db);

    const a = await createTask(
      first.board.id,
      { columnId: first.detail.columns[0]!.id, title: "A" },
      LOCAL_USER_ID,
      test.db,
    );
    const b = await createTask(
      secondBoard.id,
      { columnId: second.columns[0]!.id, title: "B" },
      LOCAL_USER_ID,
      test.db,
    );

    expect((await taskRow(a.id))?.code).toBe(deriveTaskCode(a.id));
    expect((await taskRow(b.id))?.code).toBe(deriveTaskCode(b.id));
    expect((await taskRow(a.id))?.code).not.toBe((await taskRow(b.id))?.code);
  });
});
