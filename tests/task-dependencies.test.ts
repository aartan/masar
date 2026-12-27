import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { boards, projects, taskDependencies, tasks as taskRows } from "@/db/schema";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { archiveProject, createProject } from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
import {
  createTaskDependency,
  listDependencyCandidates,
  removeTaskDependency,
} from "@/lib/server/task-dependencies";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string };
let other: { id: string };

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db, { name: "Owner", email: "owner@example.test" });
  other = await createTestUser(test.db, { name: "Other", email: "other@example.test" });
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(projects);
});

async function makeBoardWithTasks(names: string[], ownerId = owner.id) {
  const board = await createBoard({ name: "Board" }, ownerId, test.db);
  const detail = await getBoardDetail(board.id, ownerId, test.db);
  const column = detail.columns.find((item) => item.name === "To Do")!;
  const tasks = [];
  for (const title of names) {
    tasks.push(await createTask(board.id, { columnId: column.id, title }, ownerId, test.db));
  }
  return { board, detail, column, tasks };
}

describe("task dependencies service", () => {
  it("creates a dependency edge between two tasks", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B"]);
    const result = await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);

    expect(result).toEqual({
      taskId: tasks[1]!.id,
      dependsOnTaskId: tasks[0]!.id,
    });
    const rows = await test.db.select().from(taskDependencies);
    expect(rows).toEqual([{ taskId: tasks[1]!.id, dependsOnTaskId: tasks[0]!.id }]);
  });

  it("creates edges across projects in the same workspace", async () => {
    const { tasks } = await makeBoardWithTasks(["A"]);
    const projectB = await createProject({ name: "Other project" }, owner.id, test.db);
    const boardB = await createBoard(
      { name: "Board two", projectId: projectB.id },
      owner.id,
      test.db,
    );
    const detailB = await getBoardDetail(boardB.id, owner.id, test.db);
    const taskB = await createTask(
      boardB.id,
      { columnId: detailB.columns[0]!.id, title: "B" },
      owner.id,
      test.db,
    );

    await expect(
      createTaskDependency(taskB.id, tasks[0]!.id, owner.id, test.db),
    ).resolves.toBeDefined();
  });

  it("rejects a self-dependency", async () => {
    const { tasks } = await makeBoardWithTasks(["A"]);
    await expect(
      createTaskDependency(tasks[0]!.id, tasks[0]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/itself/) });
  });

  it("rejects a duplicate edge", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B"]);
    await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);
    await expect(
      createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already depends/) });
  });

  it("rejects a missing target task", async () => {
    const { tasks } = await makeBoardWithTasks(["A"]);
    await expect(
      createTaskDependency(tasks[0]!.id, "missing-task", owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects a missing dependent task", async () => {
    const { tasks } = await makeBoardWithTasks(["A"]);
    await expect(
      createTaskDependency("missing-task", tasks[0]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects an edge to another user's task", async () => {
    const { tasks } = await makeBoardWithTasks(["A"]);
    const { tasks: foreignTasks } = await makeBoardWithTasks(["Foreign"], other.id);
    await expect(
      createTaskDependency(tasks[0]!.id, foreignTasks[0]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rejects a target inside an archived project", async () => {
    const frozen = await createProject({ name: "Frozen" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen board", projectId: frozen.id },
      owner.id,
      test.db,
    );
    const frozenDetail = await getBoardDetail(frozenBoard.id, owner.id, test.db);
    const frozenTask = await createTask(
      frozenBoard.id,
      { columnId: frozenDetail.columns[0]!.id, title: "Frozen task" },
      owner.id,
      test.db,
    );
    await archiveProject(frozen.id, owner.id, test.db);

    const { tasks } = await makeBoardWithTasks(["Live"]);
    await expect(
      createTaskDependency(tasks[0]!.id, frozenTask.id, owner.id, test.db),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/archived/),
    });
  });

  it("rejects a dependent inside an archived project", async () => {
    const frozen = await createProject({ name: "Frozen" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen board", projectId: frozen.id },
      owner.id,
      test.db,
    );
    const frozenDetail = await getBoardDetail(frozenBoard.id, owner.id, test.db);
    const frozenTask = await createTask(
      frozenBoard.id,
      { columnId: frozenDetail.columns[0]!.id, title: "Frozen task" },
      owner.id,
      test.db,
    );
    await archiveProject(frozen.id, owner.id, test.db);

    const { tasks } = await makeBoardWithTasks(["Live"]);
    await expect(
      createTaskDependency(frozenTask.id, tasks[0]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/archived/) });
  });

  it("rejects a direct cycle", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B"]);
    await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);
    await expect(
      createTaskDependency(tasks[0]!.id, tasks[1]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/circular/) });
  });

  it("rejects a longer cycle", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B", "C"]);
    await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);
    await createTaskDependency(tasks[2]!.id, tasks[1]!.id, owner.id, test.db);
    await expect(
      createTaskDependency(tasks[0]!.id, tasks[2]!.id, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/circular/) });
  });

  it("removes an edge idempotently", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B"]);
    await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);

    await expect(
      removeTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db),
    ).resolves.toEqual({ ok: true });
    expect(await test.db.select().from(taskDependencies)).toEqual([]);

    // Removing again is a no-op, not an error.
    await expect(
      removeTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db),
    ).resolves.toEqual({ ok: true });
  });

  it("removing an edge still requires a writable task", async () => {
    const frozen = await createProject({ name: "Frozen" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen board", projectId: frozen.id },
      owner.id,
      test.db,
    );
    const frozenDetail = await getBoardDetail(frozenBoard.id, owner.id, test.db);
    const frozenTask = await createTask(
      frozenBoard.id,
      { columnId: frozenDetail.columns[0]!.id, title: "Frozen task" },
      owner.id,
      test.db,
    );
    await archiveProject(frozen.id, owner.id, test.db);

    await expect(
      removeTaskDependency(frozenTask.id, "anything", owner.id, test.db),
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/archived/) });
  });

  it("deleting a task cascades its edges in both directions", async () => {
    const { tasks } = await makeBoardWithTasks(["A", "B", "C"]);
    await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);
    await createTaskDependency(tasks[2]!.id, tasks[1]!.id, owner.id, test.db);

    await test.db.delete(taskRows).where(eq(taskRows.id, tasks[1]!.id));
    // Edges B→A and C→B touched B and must be gone.
    expect(await test.db.select().from(taskDependencies)).toEqual([]);
  });

  describe("dependency candidates", () => {
    it("searches across projects with project names and excludes self and existing targets", async () => {
      const projectA = await createProject({ name: "Alpha project" }, owner.id, test.db);
      const boardA = await createBoard(
        { name: "Alpha board", projectId: projectA.id },
        owner.id,
        test.db,
      );
      const detailA = await getBoardDetail(boardA.id, owner.id, test.db);
      const alpha = await createTask(
        boardA.id,
        { columnId: detailA.columns[0]!.id, title: "Ship the alpha feature" },
        owner.id,
        test.db,
      );

      const { tasks } = await makeBoardWithTasks(["Ship the beta"], owner.id);
      const beta = tasks[0]!;

      const results = await listDependencyCandidates(beta.id, "ship", owner.id, test.db);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        taskId: alpha.id,
        title: "Ship the alpha feature",
        projectName: "Alpha project",
        boardName: "Alpha board",
        done: false,
      });
    });

    it("excludes tasks in archived projects", async () => {
      const frozen = await createProject({ name: "Frozen" }, owner.id, test.db);
      const frozenBoard = await createBoard(
        { name: "Frozen board", projectId: frozen.id },
        owner.id,
        test.db,
      );
      const frozenDetail = await getBoardDetail(frozenBoard.id, owner.id, test.db);
      await createTask(
        frozenBoard.id,
        { columnId: frozenDetail.columns[0]!.id, title: "Ship frozen work" },
        owner.id,
        test.db,
      );
      await archiveProject(frozen.id, owner.id, test.db);

      const { tasks } = await makeBoardWithTasks(["Live task"], owner.id);
      const results = await listDependencyCandidates(tasks[0]!.id, "ship", owner.id, test.db);
      expect(results).toEqual([]);
    });

    it("excludes cycle-forming tasks", async () => {
      const { tasks } = await makeBoardWithTasks(["Alpha", "Beta", "Gamma"]);
      await createTaskDependency(tasks[1]!.id, tasks[0]!.id, owner.id, test.db);

      // Beta depends on Alpha, so making Alpha depend on Beta would cycle.
      const results = await listDependencyCandidates(tasks[0]!.id, "Beta", owner.id, test.db);
      expect(results).toEqual([]);
    });

    it("excludes tasks from other users", async () => {
      const { tasks } = await makeBoardWithTasks(["Ship mine"]);
      const { tasks: foreignTasks } = await makeBoardWithTasks(["Ship foreign"], other.id);
      const results = await listDependencyCandidates(tasks[0]!.id, "ship", owner.id, test.db);
      expect(results.some((candidate) => candidate.taskId === foreignTasks[0]!.id)).toBe(false);
    });

    it("returns no results for an empty query", async () => {
      const { tasks } = await makeBoardWithTasks(["Anything"]);
      expect(await listDependencyCandidates(tasks[0]!.id, "", owner.id, test.db)).toEqual([]);
      expect(await listDependencyCandidates(tasks[0]!.id, "  ", owner.id, test.db)).toEqual([]);
    });
  });
});
