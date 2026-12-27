import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getDb } from "@/db";
import { boards, tasks as tasksTable } from "@/db/schema";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { searchTasks } from "@/lib/server/search";
import { deriveTaskCode, formatTaskCode } from "@/lib/server/task-codes";
import { createTask, getTaskDetail } from "@/lib/server/tasks";
import { createLocalApp } from "@/server/app";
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
});

async function makeBoardWithTask(title: string) {
  const board = await createBoard({ name: `Board ${title}` }, LOCAL_USER_ID);
  const detail = await getBoardDetail(board.id, LOCAL_USER_ID);
  const columnId = detail.columns[0]!.id;
  const task = await createTask(board.id, { columnId, title }, LOCAL_USER_ID);
  return { board, columnId, task };
}

function request(path: string) {
  return app.request(`http://localhost${path}`);
}

describe("task identifier serialization and search", () => {
  it("exposes the formatted identifier on task payloads", async () => {
    const { board, task } = await makeBoardWithTask("Identified");

    expect(task.code).toBe(formatTaskCode(deriveTaskCode(task.id)));
    expect(task.code).toMatch(/^MAS-[0-9A-HJKMNP-TV-Z]{6}$/);

    const detail = await getTaskDetail(task.id, LOCAL_USER_ID);
    expect(detail.code).toBe(task.code);

    const boardDetail = await getBoardDetail(board.id, LOCAL_USER_ID);
    expect(boardDetail.tasks.find((item) => item.id === task.id)?.code).toBe(task.code);
  });

  it("finds a task by its formatted code, bare code, and tolerant variants", async () => {
    const { task } = await makeBoardWithTask("Searchable code");
    const bare = deriveTaskCode(task.id);

    for (const query of [
      task.code!,
      task.code!.toLowerCase(),
      bare,
      `mas-${bare.slice(0, 3)} ${bare.slice(3)}`,
      `MAS ${bare}`,
    ]) {
      const results = await searchTasks(LOCAL_USER_ID, query);
      const match = results.find((result) => result.taskId === task.id);
      expect(match, `query ${query}`).toBeDefined();
      expect(match?.code).toBe(task.code);
    }
  });

  it("still finds tasks by title and includes their code in results", async () => {
    const { task } = await makeBoardWithTask("Distinct search phrase");

    const results = await searchTasks(LOCAL_USER_ID, "Distinct search");
    const match = results.find((result) => result.taskId === task.id);
    expect(match?.code).toBe(task.code);
  });
});

describe("GET /api/tasks/by-code/:code", () => {
  it("resolves an exact code regardless of case, separators, or prefix", async () => {
    const { task } = await makeBoardWithTask("Exact lookup");
    const bare = deriveTaskCode(task.id);

    for (const code of [task.code!, task.code!.toLowerCase(), bare, `mas-${bare}`]) {
      const response = await request(`/api/tasks/by-code/${encodeURIComponent(code)}`);
      expect(response.status, code).toBe(200);
      const body = (await response.json()) as { task: { id: string; code: string } };
      expect(body.task.id).toBe(task.id);
      expect(body.task.code).toBe(task.code);
    }
  });

  it("returns 404 for an unknown code", async () => {
    await makeBoardWithTask("Unknown lookup");
    const response = await request("/api/tasks/by-code/MAS-ZZZZZZ");
    expect(response.status).toBe(404);
  });

  it("prefers an exact match over a prefix match", async () => {
    const { task } = await makeBoardWithTask("Exact beats prefix");
    const bare = deriveTaskCode(task.id);
    const other = await makeBoardWithTask("Extended sibling");
    await test.db
      .update(tasksTable)
      .set({ code: `${bare}ZZZ` })
      .where(eq(tasksTable.id, other.task.id));

    const response = await request(`/api/tasks/by-code/MAS-${bare}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { task: { id: string } };
    expect(body.task.id).toBe(task.id);
  });

  it("resolves a unique prefix (extended identifier looked up by its base)", async () => {
    const { task } = await makeBoardWithTask("Extended prefix");
    const base = deriveTaskCode(task.id, 6);
    const extended = deriveTaskCode(task.id, 9);
    await test.db.update(tasksTable).set({ code: extended }).where(eq(tasksTable.id, task.id));

    const response = await request(`/api/tasks/by-code/MAS-${base}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { task: { id: string; code: string } };
    expect(body.task.id).toBe(task.id);
    expect(body.task.code).toBe(formatTaskCode(extended));
  });

  it("returns an explicit 409 ambiguity response when several tasks share the prefix", async () => {
    const { task: first } = await makeBoardWithTask("Ambiguous one");
    const { task: second } = await makeBoardWithTask("Ambiguous two");
    await test.db.update(tasksTable).set({ code: "K7F291AAA" }).where(eq(tasksTable.id, first.id));
    await test.db.update(tasksTable).set({ code: "K7F291BBB" }).where(eq(tasksTable.id, second.id));

    const response = await request("/api/tasks/by-code/MAS-K7F291");
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: string;
      matches: Array<{ code: string; taskId: string; title: string }>;
    };
    expect(body.error).toBe("ambiguous_identifier");
    expect(body.matches.map((match) => match.code).sort()).toEqual([
      "MAS-K7F291AAA",
      "MAS-K7F291BBB",
    ]);
    expect(body.matches.map((match) => match.taskId).sort()).toEqual([first.id, second.id].sort());
    expect(body.matches.find((match) => match.taskId === first.id)?.title).toBe("Ambiguous one");
  });

  it("rejects an over-long code with 422", async () => {
    const response = await request(`/api/tasks/by-code/${"K".repeat(50)}`);
    expect(response.status).toBe(422);
  });
});
