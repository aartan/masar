import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { boards, labels, projects, taskDrafts, tasks as taskRows } from "@/db/schema";
import { createBoard, deleteBoard, getBoardDetail } from "@/lib/server/boards";
import { deleteColumn, createColumn } from "@/lib/server/columns";
import { createLabelForBoard, deleteLabel } from "@/lib/server/labels";
import { archiveProject, createProject } from "@/lib/server/projects";
import { getDashboardData } from "@/lib/server/stats";
import { getCalendarData } from "@/lib/server/calendar";
import { searchTasks } from "@/lib/server/search";
import {
  deleteTaskDraft,
  getTaskDraft,
  publishTaskDraft,
  saveTaskDraft,
} from "@/lib/server/task-drafts";
import { taskCreateSchema, taskDraftSaveSchema } from "@/lib/validation";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string };
let other: { id: string };

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db, { name: "Owner", email: "draft-owner@example.test" });
  other = await createTestUser(test.db, { name: "Other", email: "draft-other@example.test" });
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(labels);
  await test.db.delete(projects);
  await test.client.execute(
    "insert or ignore into sync_state (id, device_id) values (1, 'test-device')",
  );
  await test.client.execute("delete from sync_changes");
});

async function makeBoard(ownerId = owner.id, name = "Test board") {
  const board = await createBoard({ name }, ownerId, test.db);
  const detail = await getBoardDetail(board.id, ownerId, test.db);
  const byName = (columnName: string) => {
    const column = detail.columns.find((item) => item.name === columnName);
    if (!column) throw new Error(`Missing column ${columnName}`);
    return column;
  };
  return {
    board,
    detail,
    backlog: byName("Backlog"),
    todo: byName("To Do"),
    done: byName("Done"),
  };
}

function draftInput(overrides: Record<string, unknown> = {}) {
  return taskDraftSaveSchema.parse({ title: "Recoverable draft", ...overrides });
}

describe("task drafts service", () => {
  it("returns null before a draft exists and upserts one draft per space", async () => {
    const { board, todo, done } = await makeBoard();
    expect(await getTaskDraft(board.id, owner.id, test.db)).toBeNull();

    const label = await createLabelForBoard(
      board.id,
      { name: "Design", color: "violet" },
      owner.id,
      test.db,
    );
    const saved = await saveTaskDraft(
      board.id,
      draftInput({
        title: "  Plan launch  ",
        description: "  Draft notes  ",
        columnId: todo.id,
        priority: "high",
        complexity: "L",
        dueDate: "2026-06-15",
        labelIds: [label.id, label.id],
      }),
      owner.id,
      test.db,
    );
    expect(saved).toMatchObject({
      boardId: board.id,
      title: "Plan launch",
      description: "Draft notes",
      columnId: todo.id,
      priority: "high",
      complexity: "L",
      dueDate: "2026-06-15",
      labelIds: [label.id],
    });

    const updated = await saveTaskDraft(
      board.id,
      draftInput({
        title: "Retitled draft",
        description: "   ",
        columnId: done.id,
        priority: "low",
        complexity: null,
        dueDate: null,
        labelIds: [],
      }),
      owner.id,
      test.db,
    );
    expect(updated).toMatchObject({
      id: saved.id,
      title: "Retitled draft",
      description: null,
      columnId: done.id,
      priority: "low",
      complexity: null,
      dueDate: null,
      labelIds: [],
    });

    const rows = await test.db.select().from(taskDrafts).where(eq(taskDrafts.boardId, board.id));
    expect(rows).toHaveLength(1);
    expect(await getTaskDraft(board.id, owner.id, test.db)).toEqual(updated);
  });

  it("allows an empty-title draft for partial form values", async () => {
    const { board, todo } = await makeBoard();
    const saved = await saveTaskDraft(
      board.id,
      draftInput({ title: "   ", description: "Notes only", columnId: todo.id }),
      owner.id,
      test.db,
    );
    expect(saved).toMatchObject({ title: "", description: "Notes only" });
  });

  it("rejects columns from another space, labels from another project, and other users", async () => {
    const first = await makeBoard();
    const otherProject = await createProject({ name: "Foreign" }, owner.id, test.db);
    const foreignBoard = await createBoard(
      { name: "Foreign board", projectId: otherProject.id },
      owner.id,
      test.db,
    );
    const foreignLabel = await createLabelForBoard(
      foreignBoard.id,
      { name: "Bug", color: "rose" },
      owner.id,
      test.db,
    );
    const second = await makeBoard(owner.id, "Other board");

    await expect(
      saveTaskDraft(first.board.id, draftInput({ columnId: second.todo.id }), owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      saveTaskDraft(first.board.id, draftInput({ labelIds: [foreignLabel.id] }), owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      saveTaskDraft(first.board.id, draftInput({}), other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(getTaskDraft(first.board.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    expect(await getTaskDraft(first.board.id, owner.id, test.db)).toBeNull();
  });

  it("rejects draft writes for archived projects", async () => {
    const project = await createProject({ name: "Archived" }, owner.id, test.db);
    const board = await createBoard(
      { name: "Frozen board", projectId: project.id },
      owner.id,
      test.db,
    );
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    await archiveProject(project.id, owner.id, test.db);

    await expect(
      saveTaskDraft(board.id, draftInput({ columnId: detail.columns[0]!.id }), owner.id, test.db),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      publishTaskDraft(
        board.id,
        taskCreateSchema.parse({ title: "Nope", columnId: detail.columns[0]!.id }),
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("clears the saved column when its column is deleted and drops deleted labels", async () => {
    const { board } = await makeBoard();
    const custom = await createColumn(board.id, { name: "Custom" }, owner.id, test.db);
    const keep = await createLabelForBoard(
      board.id,
      { name: "Keep", color: "sage" },
      owner.id,
      test.db,
    );
    const remove = await createLabelForBoard(
      board.id,
      { name: "Remove", color: "amber" },
      owner.id,
      test.db,
    );
    await saveTaskDraft(
      board.id,
      draftInput({ title: "Still here", columnId: custom.id, labelIds: [keep.id, remove.id] }),
      owner.id,
      test.db,
    );

    await deleteColumn(custom.id, owner.id, test.db);
    await deleteLabel(remove.id, owner.id, test.db);

    const draft = await getTaskDraft(board.id, owner.id, test.db);
    expect(draft).toMatchObject({
      title: "Still here",
      columnId: null,
      labelIds: [keep.id],
    });
  });

  it("is hidden from task queries and never emits sync changes", async () => {
    const { board, todo } = await makeBoard();
    const label = await createLabelForBoard(
      board.id,
      { name: "Private", color: "sky" },
      owner.id,
      test.db,
    );
    await test.client.execute("delete from sync_changes");

    await saveTaskDraft(
      board.id,
      draftInput({
        title: "Secret draft",
        description: "Hidden until published",
        columnId: todo.id,
        labelIds: [label.id],
      }),
      owner.id,
      test.db,
    );

    expect(await test.db.select().from(taskRows)).toHaveLength(0);
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    expect(detail.tasks).toEqual([]);
    expect(detail.board.taskCount).toBe(0);
    expect(await searchTasks(owner.id, "Secret", 20, test.db)).toEqual([]);
    const dashboard = await getDashboardData(owner.id, test.db);
    expect(dashboard.totals.tasks).toBe(0);
    const calendar = await getCalendarData(owner.id, test.db);
    expect(calendar.tasks).toEqual([]);
    expect(
      (await test.client.execute("select count(*) as count from sync_changes")).rows[0],
    ).toEqual({ count: 0 });

    await deleteTaskDraft(board.id, owner.id, test.db);
    expect(
      (await test.client.execute("select count(*) as count from sync_changes")).rows[0],
    ).toEqual({ count: 0 });
    expect(await getTaskDraft(board.id, owner.id, test.db)).toBeNull();
    await expect(deleteTaskDraft(board.id, owner.id, test.db)).resolves.toBeUndefined();
  });

  it("publishes a draft into a real task and removes the draft", async () => {
    const { board, todo, done } = await makeBoard();
    const label = await createLabelForBoard(
      board.id,
      { name: "Launch", color: "sky" },
      owner.id,
      test.db,
    );
    await saveTaskDraft(
      board.id,
      draftInput({
        title: "Old draft title",
        description: "Old draft description",
        columnId: todo.id,
        priority: "low",
        labelIds: [label.id],
      }),
      owner.id,
      test.db,
    );
    await test.client.execute("delete from sync_changes");

    const task = await publishTaskDraft(
      board.id,
      taskCreateSchema.parse({
        title: "  Published task  ",
        description: "Full details",
        columnId: done.id,
        priority: "urgent",
        complexity: "XL",
        dueDate: "2026-08-01",
        labelIds: [label.id],
      }),
      owner.id,
      test.db,
    );

    expect(task).toMatchObject({
      boardId: board.id,
      columnId: done.id,
      title: "Published task",
      description: "Full details",
      priority: "urgent",
      complexity: "XL",
      dueDate: "2026-08-01",
      labelIds: [label.id],
      completedAt: expect.any(String),
    });
    expect(await getTaskDraft(board.id, owner.id, test.db)).toBeNull();
    expect(await test.db.select().from(taskRows)).toHaveLength(1);
    expect(await test.db.select().from(taskDrafts)).toHaveLength(0);

    const changes = await test.client.execute(
      "select entity_type from sync_changes order by entity_type",
    );
    expect(changes.rows.map((row) => row.entity_type)).toEqual(["task", "task_label"]);
  });

  it("publishes even when no draft was saved yet", async () => {
    const { board, todo } = await makeBoard();
    const task = await publishTaskDraft(
      board.id,
      taskCreateSchema.parse({ title: "Quick create", columnId: todo.id }),
      owner.id,
      test.db,
    );
    expect(task.title).toBe("Quick create");
    expect(await getTaskDraft(board.id, owner.id, test.db)).toBeNull();
  });

  it("keeps the draft intact when publishing fails validation", async () => {
    const { board, todo } = await makeBoard();
    const otherBoard = await makeBoard(owner.id, "Other board");
    await saveTaskDraft(
      board.id,
      draftInput({ title: "Must survive", description: "Keep me", columnId: todo.id }),
      owner.id,
      test.db,
    );

    await expect(
      publishTaskDraft(
        board.id,
        taskCreateSchema.parse({ title: "Invalid", columnId: otherBoard.todo.id }),
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(await getTaskDraft(board.id, owner.id, test.db)).toMatchObject({
      title: "Must survive",
      description: "Keep me",
      columnId: todo.id,
    });
  });

  it("deletes the draft when its space is deleted", async () => {
    const { board, todo } = await makeBoard();
    await saveTaskDraft(
      board.id,
      draftInput({ title: "Goes away", columnId: todo.id }),
      owner.id,
      test.db,
    );
    await deleteBoard(board.id, owner.id, test.db);
    expect(await test.db.select().from(taskDrafts)).toHaveLength(0);
  });
});
