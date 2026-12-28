import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { eq } from "drizzle-orm";

import {
  boards,
  columns,
  comments,
  labels,
  projects,
  subtasks,
  taskLabels,
  tasks,
} from "@/db/schema";
import { ApiError, handleRouteError } from "@/lib/api";
import { addDaysIso, todayIso } from "@/lib/dates";
import {
  createBoard,
  deleteBoard,
  getBoardDetail,
  listBoards,
  moveBoard,
  reorderBoards,
  updateBoard,
} from "@/lib/server/boards";
import { createColumn, deleteColumn, reorderColumns, updateColumn } from "@/lib/server/columns";
import { createComment, deleteComment } from "@/lib/server/comments";
import {
  createLabel,
  createLabelForBoard,
  deleteLabel,
  listGlobalLabels,
  listProjectLabels,
  updateLabel,
} from "@/lib/server/labels";
import {
  archiveProject,
  createProject,
  deleteProject,
  getProjectDetail,
  listProjects,
  reorderProjects,
  restoreProject,
  updateProject,
} from "@/lib/server/projects";
import { getWhiteboardScene, MAX_SCENE_BYTES, saveWhiteboardScene } from "@/lib/server/whiteboards";
import {
  getNoteDocument,
  MAX_NOTE_BYTES,
  saveNoteContent,
  saveNoteDocument,
} from "@/lib/server/notes";
import { createSubtask, deleteSubtask, updateSubtask } from "@/lib/server/subtasks";
import {
  createTask,
  deleteTask,
  deleteTasks,
  duplicateTask,
  getTaskDetail,
  moveTaskToBoard,
  moveTasksToBoard,
  reorderTasks,
  updateTask,
} from "@/lib/server/tasks";
import { getCalendarData } from "@/lib/server/calendar";
import { getDashboardData } from "@/lib/server/stats";
import { searchTasks } from "@/lib/server/search";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string; name: string; email: string };
let other: { id: string; name: string; email: string };

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db, {
    name: "Owner",
    email: "owner@example.test",
  });
  other = await createTestUser(test.db, {
    name: "Other",
    email: "other@example.test",
  });
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(labels);
  await test.db.delete(projects);
});

async function makeBoard(name = "Test board", ownerId = owner.id, projectId?: string) {
  const board = await createBoard({ name, projectId }, ownerId, test.db);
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
    inProgress: byName("In Progress"),
    review: byName("In Review"),
    done: byName("Done"),
  };
}

function getOrderedTaskIds(
  taskList: Array<{ id: string; columnId: string; position: number }>,
  columnId: string,
): string[] {
  return taskList
    .filter((task) => task.columnId === columnId)
    .sort((a, b) => a.position - b.position)
    .map((task) => task.id);
}

describe("boards", () => {
  it("creates the five starter columns with exactly one completion column", async () => {
    const { board, detail } = await makeBoard("Launch");

    expect(board.name).toBe("Launch");
    expect(board.taskCount).toBe(0);
    expect(detail.columns.map((column) => column.name)).toEqual([
      "Backlog",
      "To Do",
      "In Progress",
      "In Review",
      "Done",
    ]);
    expect(detail.columns.filter((column) => column.isDone)).toHaveLength(1);
    expect(detail.columns.find((column) => column.isDone)?.name).toBe("Done");
    expect(detail.columns.map((column) => column.position)).toEqual([0, 1, 2, 3, 4]);
  });

  it("lists boards in position order and updates metadata", async () => {
    const first = await createBoard({ name: "First" }, owner.id, test.db);
    await createBoard({ name: "Second" }, owner.id, test.db);

    const updated = await updateBoard(
      first.id,
      { name: "Renamed", description: "A better description" },
      owner.id,
      test.db,
    );
    expect(updated.name).toBe("Renamed");
    expect(updated.description).toBe("A better description");

    const list = await listBoards(owner.id, test.db);
    expect(list.map((item) => item.name)).toEqual(["Renamed", "Second"]);
  });

  it("stores descriptions for every space type and clears empty ones", async () => {
    const spaces = [
      ["kanban", "Plan the launch"],
      ["whiteboard", "Sketch the flow"],
      ["note", "Capture the meeting"],
    ] as const;

    for (const [type, description] of spaces) {
      const board = await createBoard(
        { name: `${type} space`, type, description },
        owner.id,
        test.db,
      );
      expect(board.description).toBe(description);

      const detail = await getBoardDetail(board.id, owner.id, test.db);
      expect(detail.board.description).toBe(description);

      const cleared = await updateBoard(board.id, { description: "   " }, owner.id, test.db);
      expect(cleared.description).toBeNull();
    }
  });

  it("reorders boards and rejects incomplete or duplicate orders", async () => {
    const first = await createBoard({ name: "First" }, owner.id, test.db);
    const second = await createBoard({ name: "Second" }, owner.id, test.db);
    const third = await createBoard({ name: "Third" }, owner.id, test.db);

    const reordered = await reorderBoards([third.id, first.id, second.id], owner.id, test.db);
    expect(reordered.map((item) => item.name)).toEqual(["Third", "First", "Second"]);
    expect(reordered.map((item) => item.position)).toEqual([0, 1, 2]);

    await expect(reorderBoards([first.id, second.id], owner.id, test.db)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      reorderBoards([first.id, first.id, second.id, third.id], owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects updates for unknown boards", async () => {
    await expect(updateBoard("missing", { name: "Nope" }, owner.id, test.db)).rejects.toMatchObject(
      { status: 404 },
    );
  });
});

describe("projects", () => {
  it("creates boards under the default project and groups them", async () => {
    const { board } = await makeBoard("First board");
    const list = await listProjects(owner.id, test.db);
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe("General");
    expect(list[0]?.boardCount).toBe(1);
    expect(board.projectId).toBe(list[0]?.id);
    expect(board.type).toBe("kanban");
  });

  it("creates, renames, reorders, archives and restores projects", async () => {
    const a = await createProject(
      { name: "Alpha", description: "Marketing site" },
      owner.id,
      test.db,
    );
    const b = await createProject({ name: "Beta" }, owner.id, test.db);
    expect(a.position).toBe(0);
    expect(b.position).toBe(1);
    expect(a.description).toBe("Marketing site");

    const renamed = await updateProject(
      a.id,
      { name: "Alpha 2", description: "Redesign and launch" },
      owner.id,
      test.db,
    );
    expect(renamed.name).toBe("Alpha 2");
    expect(renamed.description).toBe("Redesign and launch");

    const reordered = await reorderProjects([b.id, a.id], owner.id, test.db);
    expect(reordered.map((project) => project.id)).toEqual([b.id, a.id]);

    const archived = await archiveProject(a.id, owner.id, test.db);
    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).not.toBeNull();

    const restored = await restoreProject(a.id, owner.id, test.db);
    expect(restored.archived).toBe(false);
    expect(restored.archivedAt).toBeNull();
  });

  it("returns project-scoped totals, upcoming work, and activity", async () => {
    const project = await createProject(
      { name: "Launch", description: "Ship the release" },
      owner.id,
      test.db,
    );
    const board = await createBoard({ name: "Sprint", projectId: project.id }, owner.id, test.db);
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    const task = await createTask(
      board.id,
      {
        columnId: detail.columns[0]!.id,
        title: "Write release notes",
        complexity: "M",
        dueDate: addDaysIso(todayIso(), 2),
      },
      owner.id,
      test.db,
    );
    await createBoard(
      { name: "Release sketch", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );

    const projectDetail = await getProjectDetail(project.id, owner.id, test.db);
    expect(projectDetail.project.description).toBe("Ship the release");
    expect(projectDetail.totals).toMatchObject({
      boards: 2,
      tasks: 1,
      open: 1,
      totalEffort: 3,
    });
    expect(projectDetail.upcoming.map((item) => item.id)).toContain(task.id);
    expect(projectDetail.activity.some((item) => item.title === task.title)).toBe(true);
    expect(projectDetail.activity.some((item) => item.kind === "whiteboard")).toBe(true);

    const dashboard = await getDashboardData(owner.id, test.db);
    expect(dashboard.projects.map((item) => item.id)).toContain(project.id);
    expect(dashboard.activity.some((item) => item.projectId === project.id)).toBe(true);
    expect(dashboard.totals.projects).toBe(1);
  });

  it("moves a board into another project and reorders within it", async () => {
    const source = await createProject({ name: "Source" }, owner.id, test.db);
    const target = await createProject({ name: "Target" }, owner.id, test.db);
    const one = await createBoard({ name: "One", projectId: target.id }, owner.id, test.db);
    const two = await createBoard({ name: "Two", projectId: source.id }, owner.id, test.db);

    const result = await moveBoard(
      { projectId: target.id, boardIds: [two.id, one.id] },
      owner.id,
      test.db,
    );
    const inTarget = result
      .filter((board) => board.projectId === target.id)
      .sort((a, b) => a.position - b.position)
      .map((board) => board.id);
    expect(inTarget).toEqual([two.id, one.id]);
    expect(result.find((board) => board.id === two.id)?.projectId).toBe(target.id);
  });

  it("refuses to create or mutate anything in an archived project", async () => {
    const project = await createProject({ name: "Frozen" }, owner.id, test.db);
    const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    const column = detail.columns[0]!;
    const task = await createTask(
      board.id,
      { columnId: column.id, title: "Frozen task" },
      owner.id,
      test.db,
    );
    const label = await createLabelForBoard(board.id, { name: "Frozen label" }, owner.id, test.db);
    const subtask = await createSubtask(task.id, "Frozen subtask", owner.id, test.db);
    const comment = await createComment(
      { taskId: task.id },
      { body: "Frozen comment" },
      owner.id,
      test.db,
    );
    const whiteboard = await createBoard(
      { name: "Canvas", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );
    const note = await createBoard(
      { name: "Note", type: "note", projectId: project.id },
      owner.id,
      test.db,
    );
    await archiveProject(project.id, owner.id, test.db);

    const operations: Record<string, () => Promise<unknown>> = {
      createBoard: () => createBoard({ name: "New", projectId: project.id }, owner.id, test.db),
      updateBoard: () => updateBoard(board.id, { name: "Renamed" }, owner.id, test.db),
      deleteBoard: () => deleteBoard(board.id, owner.id, test.db),
      moveBoard: () =>
        moveBoard({ projectId: project.id, boardIds: [board.id] }, owner.id, test.db),
      createColumn: () => createColumn(board.id, { name: "New column" }, owner.id, test.db),
      updateColumn: () => updateColumn(column.id, { name: "Renamed column" }, owner.id, test.db),
      reorderColumns: () => reorderColumns(board.id, [column.id], owner.id, test.db),
      createTask: () =>
        createTask(board.id, { columnId: column.id, title: "New task" }, owner.id, test.db),
      updateTask: () => updateTask(task.id, { title: "Renamed task" }, owner.id, test.db),
      deleteTask: () => deleteTask(task.id, owner.id, test.db),
      createLabel: () => createLabelForBoard(board.id, { name: "New label" }, owner.id, test.db),
      updateLabel: () => updateLabel(label.id, { name: "Renamed label" }, owner.id, test.db),
      deleteLabel: () => deleteLabel(label.id, owner.id, test.db),
      createSubtask: () => createSubtask(task.id, "New subtask", owner.id, test.db),
      updateSubtask: () =>
        updateSubtask(subtask.id, { title: "Renamed subtask" }, owner.id, test.db),
      deleteSubtask: () => deleteSubtask(subtask.id, owner.id, test.db),
      createComment: () =>
        createComment({ taskId: task.id }, { body: "New comment" }, owner.id, test.db),
      deleteComment: () => deleteComment(comment.id, owner.id, test.db),
      updateProject: () =>
        updateProject(project.id, { name: "Renamed project" }, owner.id, test.db),
      saveWhiteboardScene: () => saveWhiteboardScene(whiteboard.id, "{}", owner.id, test.db),
      saveRichNote: () =>
        saveNoteContent(note.id, { format: "rich", document: "[]" }, owner.id, test.db),
      saveMarkdownNote: () =>
        saveNoteContent(note.id, { format: "markdown", markdown: "# nope" }, owner.id, test.db),
    };
    for (const [name, operation] of Object.entries(operations)) {
      await expect(operation(), name).rejects.toMatchObject({ status: 409 });
    }
  });

  it("requires the archived project name before permanent deletion", async () => {
    const project = await createProject({ name: "Doomed" }, owner.id, test.db);
    await createBoard({ name: "Board A", projectId: project.id }, owner.id, test.db);
    await expect(deleteProject(project.id, owner.id, project.name, test.db)).rejects.toMatchObject({
      status: 409,
    });

    await archiveProject(project.id, owner.id, test.db);
    await expect(deleteProject(project.id, owner.id, "wrong name", test.db)).rejects.toMatchObject({
      status: 400,
    });
    await deleteProject(project.id, owner.id, project.name, test.db);
    expect(await listProjects(owner.id, test.db)).toHaveLength(0);
    expect(await listBoards(owner.id, test.db)).toHaveLength(0);
  });

  it("scopes projects to their owner", async () => {
    const mine = await createProject({ name: "Mine" }, owner.id, test.db);
    const attempts = [
      () => getProjectDetail(mine.id, other.id, test.db),
      () => updateProject(mine.id, { name: "Stolen" }, other.id, test.db),
      () => archiveProject(mine.id, other.id, test.db),
      () => deleteProject(mine.id, other.id, mine.name, test.db),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({ status: 404 });
    }
    expect((await listProjects(owner.id, test.db))[0]).toMatchObject({
      name: "Mine",
      archived: false,
    });
  });
});

describe("whiteboards", () => {
  async function makeWhiteboard(projectName = "WB project") {
    const project = await createProject({ name: projectName }, owner.id, test.db);
    const board = await createBoard(
      { name: "Canvas", type: "whiteboard", projectId: project.id },
      owner.id,
      test.db,
    );
    return { project, board };
  }

  it("creates a whiteboard board with no columns and an empty scene", async () => {
    const { board } = await makeWhiteboard();
    expect(board.type).toBe("whiteboard");

    const detail = await getBoardDetail(board.id, owner.id, test.db);
    expect(detail.columns).toHaveLength(0);

    const scene = await getWhiteboardScene(board.id, owner.id, test.db);
    expect(scene.scene).toBe("{}");
  });

  it("saves and reloads a scene", async () => {
    const { board } = await makeWhiteboard();
    const payload = JSON.stringify({ elements: [{ id: "a", type: "rectangle" }] });
    const saved = await saveWhiteboardScene(board.id, payload, owner.id, test.db);
    expect(saved.scene).toBe(payload);

    const reloaded = await getWhiteboardScene(board.id, owner.id, test.db);
    expect(reloaded.scene).toBe(payload);
  });

  it("rejects a scene over the size limit", async () => {
    const { board } = await makeWhiteboard("Too big");
    const huge = "x".repeat(MAX_SCENE_BYTES + 1);
    await expect(saveWhiteboardScene(board.id, huge, owner.id, test.db)).rejects.toMatchObject({
      status: 413,
    });
  });

  it("refuses to save a scene for a non-whiteboard board", async () => {
    const { board } = await makeBoard("Kanban board");
    await expect(saveWhiteboardScene(board.id, "{}", owner.id, test.db)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("rejects cross-account access to a scene", async () => {
    const { board } = await makeWhiteboard();
    await expect(getWhiteboardScene(board.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(saveWhiteboardScene(board.id, "{}", other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("notes", () => {
  async function makeNote(projectName = "Note project") {
    const project = await createProject({ name: projectName }, owner.id, test.db);
    const board = await createBoard(
      { name: "Meeting notes", type: "note", projectId: project.id },
      owner.id,
      test.db,
    );
    return { project, board };
  }

  it("creates a note board with no columns and an empty document", async () => {
    const { board } = await makeNote();
    expect(board.type).toBe("note");
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    expect(detail.columns).toEqual([]);
    expect(detail.tasks).toEqual([]);
    expect(detail.labels).toEqual([]);

    const document = await getNoteDocument(board.id, owner.id, test.db);
    expect(document.document).toBe("[]");
  });

  it("counts notes in the project summary", async () => {
    const { project } = await makeNote();
    const summaries = await listProjects(owner.id, test.db);
    const summary = summaries.find((item) => item.id === project.id);
    expect(summary?.noteCount).toBe(1);
    expect(summary?.kanbanCount).toBe(0);
    expect(summary?.whiteboardCount).toBe(0);
  });

  it("exposes note format on project detail boards", async () => {
    const { project, board } = await makeNote("Note format project");
    expect(board.noteFormat).toBe("rich");

    let detail = await getProjectDetail(project.id, owner.id, test.db);
    expect(detail.boards.find((item) => item.id === board.id)?.noteFormat).toBe("rich");

    await saveNoteContent(
      board.id,
      { format: "markdown", markdown: "# Meeting notes" },
      owner.id,
      test.db,
    );
    detail = await getProjectDetail(project.id, owner.id, test.db);
    expect(detail.boards.find((item) => item.id === board.id)?.noteFormat).toBe("markdown");

    await saveNoteContent(board.id, { format: "rich", document: "[]" }, owner.id, test.db);
    detail = await getProjectDetail(project.id, owner.id, test.db);
    expect(detail.boards.find((item) => item.id === board.id)?.noteFormat).toBe("rich");
  });

  it("leaves note format unset for non-note spaces", async () => {
    const project = await createProject({ name: "Mixed project" }, owner.id, test.db);
    const board = await createBoard({ name: "Kanban", projectId: project.id }, owner.id, test.db);
    const detail = await getProjectDetail(project.id, owner.id, test.db);
    expect(detail.boards.find((item) => item.id === board.id)?.noteFormat).toBeNull();
  });

  it("saves and reloads a document", async () => {
    const { board } = await makeNote();
    const payload = JSON.stringify([{ id: "block-1", type: "paragraph", content: "Hello notes" }]);
    const saved = await saveNoteDocument(board.id, payload, owner.id, test.db);
    expect(saved.document).toBe(payload);

    const reloaded = await getNoteDocument(board.id, owner.id, test.db);
    expect(reloaded.document).toBe(payload);
    expect(reloaded.format).toBe("rich");
    expect(reloaded.markdown).toBeNull();
  });

  it("stores a markdown source without touching the rich document", async () => {
    const { board } = await makeNote("Markdown note");
    const rich = JSON.stringify([{ id: "block-1", type: "paragraph", content: "Hello notes" }]);
    await saveNoteDocument(board.id, rich, owner.id, test.db);

    const source = "# Title\n\nSome **bold** text.\n";
    const saved = await saveNoteContent(
      board.id,
      { format: "markdown", markdown: source },
      owner.id,
      test.db,
    );
    expect(saved.format).toBe("markdown");
    expect(saved.markdown).toBe(source);

    const reloaded = await getNoteDocument(board.id, owner.id, test.db);
    expect(reloaded.format).toBe("markdown");
    expect(reloaded.markdown).toBe(source);
    expect(reloaded.document).toBe(rich);

    const edited = "# Title\n\nEdited.\n";
    await saveNoteContent(board.id, { format: "markdown", markdown: edited }, owner.id, test.db);
    const afterEdit = await getNoteDocument(board.id, owner.id, test.db);
    expect(afterEdit.markdown).toBe(edited);
    expect(afterEdit.document).toBe(rich);
  });

  it("switches a note back to rich text, dropping the markdown snapshot", async () => {
    const { board } = await makeNote("Round trip");
    await saveNoteContent(board.id, { format: "markdown", markdown: "# Title" }, owner.id, test.db);

    const imported = JSON.stringify([{ id: "block-9", type: "heading", props: { level: 1 } }]);
    const saved = await saveNoteContent(
      board.id,
      { format: "rich", document: imported },
      owner.id,
      test.db,
    );
    expect(saved.format).toBe("rich");
    expect(saved.document).toBe(imported);

    const reloaded = await getNoteDocument(board.id, owner.id, test.db);
    expect(reloaded.format).toBe("rich");
    expect(reloaded.document).toBe(imported);
    expect(reloaded.markdown).toBeNull();
  });

  it("rejects a markdown source over the size limit", async () => {
    const { board } = await makeNote("Too big markdown");
    const huge = "x".repeat(MAX_NOTE_BYTES + 1);
    await expect(
      saveNoteContent(board.id, { format: "markdown", markdown: huge }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("rejects a markdown save without a source", async () => {
    const { board } = await makeNote("Missing source");
    await expect(
      saveNoteContent(board.id, { format: "markdown" }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects a document over the size limit", async () => {
    const { board } = await makeNote("Too big");
    const huge = "x".repeat(MAX_NOTE_BYTES + 1);
    await expect(saveNoteDocument(board.id, huge, owner.id, test.db)).rejects.toMatchObject({
      status: 413,
    });
  });

  it("refuses to save a document for a non-note board", async () => {
    const { board } = await makeBoard("Kanban board");
    await expect(saveNoteDocument(board.id, "[]", owner.id, test.db)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("rejects cross-account access to a note document", async () => {
    const { board } = await makeNote();
    await expect(getNoteDocument(board.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(saveNoteDocument(board.id, "[]", other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("columns", () => {
  it("enforces a single completion column and unique names", async () => {
    const { board, todo, done } = await makeBoard();

    const newDone = await updateColumn(todo.id, { isDone: true }, owner.id, test.db);
    expect(newDone.isDone).toBe(true);

    const refreshed = await getBoardDetail(board.id, owner.id, test.db);
    expect(refreshed.columns.filter((column) => column.isDone).map((column) => column.id)).toEqual([
      todo.id,
    ]);
    expect(refreshed.columns.find((column) => column.id === done.id)?.isDone).toBe(false);

    await expect(
      createColumn(board.id, { name: "Backlog" }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("moves tasks to the first remaining column when deleted", async () => {
    const { board, backlog, review } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: review.id, title: "Move me" },
      owner.id,
      test.db,
    );

    const result = await deleteColumn(review.id, owner.id, test.db);
    expect(result.movedTasks).toBe(1);
    expect(result.targetColumnId).toBe(backlog.id);

    const refreshed = await getBoardDetail(board.id, owner.id, test.db);
    expect(refreshed.columns.map((column) => column.name)).toEqual([
      "Backlog",
      "To Do",
      "In Progress",
      "Done",
    ]);
    const moved = refreshed.tasks.find((item) => item.id === task.id);
    expect(moved?.columnId).toBe(backlog.id);
  });

  it("refuses to delete the last column", async () => {
    const { board, backlog, todo, inProgress, review, done } = await makeBoard();
    for (const column of [todo, inProgress, review, done]) {
      await deleteColumn(column.id, owner.id, test.db);
    }
    await expect(deleteColumn(backlog.id, owner.id, test.db)).rejects.toMatchObject({
      status: 400,
    });
    expect((await getBoardDetail(board.id, owner.id, test.db)).columns).toHaveLength(1);
  });

  it("reorders every column and rejects incomplete payloads", async () => {
    const { board, detail } = await makeBoard();
    const reversed = [...detail.columns].reverse().map((column) => column.id);

    const result = await reorderColumns(board.id, reversed, owner.id, test.db);
    expect(result.map((column) => column.id)).toEqual(reversed);
    expect(result.map((column) => column.position)).toEqual([0, 1, 2, 3, 4]);

    await expect(
      reorderColumns(board.id, reversed.slice(1), owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("tasks", () => {
  it("appends tasks to a column and returns full details", async () => {
    const { board, todo } = await makeBoard();

    const first = await createTask(
      board.id,
      { columnId: todo.id, title: "First", priority: "high" },
      owner.id,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: todo.id, title: "Second" },
      owner.id,
      test.db,
    );

    expect(first.position).toBe(0);
    expect(second.position).toBe(1);
    expect(first.priority).toBe("high");
    expect(first.subtasks).toEqual([]);
    expect(first.comments).toEqual([]);

    const refreshed = await getBoardDetail(board.id, owner.id, test.db);
    expect(refreshed.board.taskCount).toBe(2);
    expect(refreshed.tasks.map((task) => task.title).sort()).toEqual(["First", "Second"]);
  });

  it("persists and clears size estimates and copies them when duplicating", async () => {
    const { board, todo } = await makeBoard();

    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Estimated task", complexity: "L" },
      owner.id,
      test.db,
    );
    expect(task.complexity).toBe("L");

    const updated = await updateTask(task.id, { complexity: "XS" }, owner.id, test.db);
    expect(updated.complexity).toBe("XS");

    const copy = await duplicateTask(task.id, owner.id, test.db);
    expect(copy.complexity).toBe("XS");

    const cleared = await updateTask(task.id, { complexity: null }, owner.id, test.db);
    expect(cleared.complexity).toBeNull();
  });

  it("marks tasks complete when created in a done column", async () => {
    const { board, done } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: done.id, title: "Already done" },
      owner.id,
      test.db,
    );
    expect(task.completedAt).not.toBeNull();
  });

  it("rejects columns from another space and labels from another project", async () => {
    const first = await makeBoard("First");
    const second = await makeBoard("Second");
    const secondLabel = await createLabelForBoard(
      second.board.id,
      { name: "Ops" },
      owner.id,
      test.db,
    );

    await expect(
      createTask(
        first.board.id,
        { columnId: second.todo.id, title: "Wrong board" },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });

    // Both spaces share the default project, so a project label is available
    // across them.
    const shared = await createTask(
      first.board.id,
      {
        columnId: first.todo.id,
        title: "Shared label",
        labelIds: [secondLabel.id],
      },
      owner.id,
      test.db,
    );
    expect(shared.labelIds).toEqual([secondLabel.id]);

    // A label from a different project is not available in this space.
    const otherProject = await createProject({ name: "Other" }, owner.id, test.db);
    const otherBoard = await createBoard(
      { name: "Other board", projectId: otherProject.id },
      owner.id,
      test.db,
    );
    const foreignLabel = await createLabelForBoard(
      otherBoard.id,
      { name: "Foreign" },
      owner.id,
      test.db,
    );
    await expect(
      createTask(
        first.board.id,
        {
          columnId: first.todo.id,
          title: "Wrong label",
          labelIds: [foreignLabel.id],
        },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("updates properties, labels, and completion state when moving columns", async () => {
    const { board, todo, done } = await makeBoard();
    const label = await createLabelForBoard(
      board.id,
      { name: "Design", color: "violet" },
      owner.id,
      test.db,
    );
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Original" },
      owner.id,
      test.db,
    );

    const updated = await updateTask(
      task.id,
      {
        title: "Updated",
        description: "Details",
        priority: "urgent",
        dueDate: "2026-12-01",
        labelIds: [label.id],
      },
      owner.id,
      test.db,
    );
    expect(updated).toMatchObject({
      title: "Updated",
      description: "Details",
      priority: "urgent",
      dueDate: "2026-12-01",
      labelIds: [label.id],
    });

    const completed = await updateTask(task.id, { columnId: done.id }, owner.id, test.db);
    expect(completed.columnId).toBe(done.id);
    expect(completed.completedAt).not.toBeNull();

    const reopened = await updateTask(task.id, { columnId: todo.id }, owner.id, test.db);
    expect(reopened.completedAt).toBeNull();

    const cleared = await updateTask(
      task.id,
      { description: null, dueDate: null, labelIds: [] },
      owner.id,
      test.db,
    );
    expect(cleared.description).toBeNull();
    expect(cleared.dueDate).toBeNull();
    expect(cleared.labelIds).toEqual([]);
  });

  it("duplicates labels and subtasks without comments", async () => {
    const { board, todo } = await makeBoard();
    const label = await createLabelForBoard(board.id, { name: "Design" }, owner.id, test.db);
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Source", labelIds: [label.id] },
      owner.id,
      test.db,
    );
    await createSubtask(task.id, "Write copy", owner.id, test.db);
    await createComment({ taskId: task.id }, { body: "A comment" }, owner.id, test.db);

    const copy = await duplicateTask(task.id, owner.id, test.db);
    expect(copy.id).not.toBe(task.id);
    expect(copy.title).toBe("Source (copy)");
    expect(copy.labelIds).toEqual([label.id]);
    expect(copy.subtasks.map((subtask) => subtask.title)).toEqual(["Write copy"]);
    expect(copy.comments).toEqual([]);
    expect(copy.position).toBe(task.position + 1);
  });

  it("deletes tasks and their children", async () => {
    const { board, todo } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Delete me" },
      owner.id,
      test.db,
    );
    await createSubtask(task.id, "Child", owner.id, test.db);
    await createComment({ taskId: task.id }, { body: "Comment" }, owner.id, test.db);

    await deleteTask(task.id, owner.id, test.db);

    expect(await test.db.select().from(tasks).where(eq(tasks.id, task.id))).toEqual([]);
    expect(await test.db.select().from(subtasks).where(eq(subtasks.taskId, task.id))).toEqual([]);
    expect(await test.db.select().from(comments).where(eq(comments.taskId, task.id))).toEqual([]);
  });
});

describe("task reordering", () => {
  it("persists a complete order across columns and normalizes positions", async () => {
    const { board, todo, inProgress } = await makeBoard();
    const a = await createTask(board.id, { columnId: todo.id, title: "A" }, owner.id, test.db);
    const b = await createTask(board.id, { columnId: todo.id, title: "B" }, owner.id, test.db);
    const c = await createTask(
      board.id,
      { columnId: inProgress.id, title: "C" },
      owner.id,
      test.db,
    );

    const refreshed = await getBoardDetail(board.id, owner.id, test.db);
    const ordered = await reorderTasks(
      board.id,
      {
        columns: refreshed.columns.map((column) => ({
          columnId: column.id,
          taskIds: column.id === inProgress.id ? [a.id, c.id] : column.id === todo.id ? [b.id] : [],
        })),
      },
      owner.id,
      test.db,
    );

    const byId = new Map(ordered.map((task) => [task.id, task]));
    expect(byId.get(a.id)?.columnId).toBe(inProgress.id);
    expect(byId.get(a.id)?.position).toBe(0);
    expect(byId.get(c.id)?.position).toBe(1);
    expect(byId.get(b.id)?.columnId).toBe(todo.id);
    expect(byId.get(b.id)?.position).toBe(0);
  });

  it("sets and clears completion state when moving through the done column", async () => {
    const { board, todo, done } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Move" },
      owner.id,
      test.db,
    );
    const refreshed = await getBoardDetail(board.id, owner.id, test.db);

    const completed = await reorderTasks(
      board.id,
      {
        columns: refreshed.columns.map((column) => ({
          columnId: column.id,
          taskIds: column.id === done.id ? [task.id] : [],
        })),
      },
      owner.id,
      test.db,
    );
    expect(completed.find((item) => item.id === task.id)?.completedAt).not.toBeNull();

    const reopened = await reorderTasks(
      board.id,
      {
        columns: refreshed.columns.map((column) => ({
          columnId: column.id,
          taskIds: column.id === todo.id ? [task.id] : [],
        })),
      },
      owner.id,
      test.db,
    );
    expect(reopened.find((item) => item.id === task.id)?.completedAt).toBeNull();
  });

  it("rejects incomplete, duplicated, and foreign task orders", async () => {
    const { board, todo } = await makeBoard();
    const otherBoard = await makeBoard("Other", other.id);
    const task = await createTask(board.id, { columnId: todo.id, title: "One" }, owner.id, test.db);
    const otherTask = await createTask(
      otherBoard.board.id,
      { columnId: otherBoard.todo.id, title: "Other task" },
      other.id,
      test.db,
    );
    const refreshed = await getBoardDetail(board.id, owner.id, test.db);
    const emptyOrder = refreshed.columns.map((column) => ({
      columnId: column.id,
      taskIds: [] as string[],
    }));

    await expect(
      reorderTasks(board.id, { columns: emptyOrder }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      reorderTasks(
        board.id,
        {
          columns: emptyOrder.map((column) => ({
            ...column,
            taskIds: column.columnId === todo.id ? [task.id, task.id] : [],
          })),
        },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      reorderTasks(
        board.id,
        {
          columns: emptyOrder.map((column) => ({
            ...column,
            taskIds: column.columnId === todo.id ? [otherTask.id] : [],
          })),
        },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      reorderTasks(board.id, { columns: emptyOrder.slice(1) }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("task board moves", () => {
  it("moves a task to another board's To Do column and preserves its data", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    const label = await createLabelForBoard(source.board.id, { name: "Design" }, owner.id, test.db);
    const task = await createTask(
      source.board.id,
      {
        columnId: source.todo.id,
        title: "Carried over",
        description: "Details",
        priority: "high",
        complexity: "M",
        dueDate: "2026-12-01",
        labelIds: [label.id],
      },
      owner.id,
      test.db,
    );

    const moved = await moveTaskToBoard(task.id, { boardId: target.board.id }, owner.id, test.db);
    expect(moved).toMatchObject({
      boardId: target.board.id,
      columnId: target.todo.id,
      title: "Carried over",
      description: "Details",
      priority: "high",
      complexity: "M",
      dueDate: "2026-12-01",
    });
    expect(moved.completedAt).toBeNull();
    expect(moved.labelIds).toEqual([label.id]);

    const sourceDetail = await getBoardDetail(source.board.id, owner.id, test.db);
    expect(sourceDetail.board.taskCount).toBe(0);
    const targetDetail = await getBoardDetail(target.board.id, owner.id, test.db);
    expect(targetDetail.board.taskCount).toBe(1);
    expect(targetDetail.tasks[0]?.id).toBe(task.id);
  });

  it("appends the task at the end of the destination column", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    await createTask(
      target.board.id,
      { columnId: target.todo.id, title: "First" },
      owner.id,
      test.db,
    );
    await createTask(
      target.board.id,
      { columnId: target.todo.id, title: "Second" },
      owner.id,
      test.db,
    );
    const task = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Moved in" },
      owner.id,
      test.db,
    );

    const moved = await moveTaskToBoard(task.id, { boardId: target.board.id }, owner.id, test.db);
    expect(moved.columnId).toBe(target.todo.id);
    expect(moved.position).toBe(2);
  });

  it("stamps completion when the destination's default column is a completion column", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    await updateColumn(target.todo.id, { isDone: true }, owner.id, test.db);
    const task = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Done on arrival" },
      owner.id,
      test.db,
    );

    const moved = await moveTaskToBoard(task.id, { boardId: target.board.id }, owner.id, test.db);
    expect(moved.columnId).toBe(target.todo.id);
    expect(moved.completedAt).not.toBeNull();
  });

  it("falls back to the first column when the destination has no To Do column", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    await updateColumn(target.todo.id, { name: "Queue" }, owner.id, test.db);
    const task = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Fallback" },
      owner.id,
      test.db,
    );

    const moved = await moveTaskToBoard(task.id, { boardId: target.board.id }, owner.id, test.db);
    expect(moved.columnId).toBe(target.backlog.id);
  });

  it("rejects invalid destinations", async () => {
    const source = await makeBoard("Source");
    const task = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Stay put" },
      owner.id,
      test.db,
    );

    await expect(
      moveTaskToBoard(task.id, { boardId: source.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });

    const sketch = await createBoard({ name: "Sketch", type: "whiteboard" }, owner.id, test.db);
    await expect(
      moveTaskToBoard(task.id, { boardId: sketch.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      moveTaskToBoard(randomUUID(), { boardId: source.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });

    const theirs = await makeBoard("Theirs", other.id);
    await expect(
      moveTaskToBoard(task.id, { boardId: theirs.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });

    const frozen = await createProject({ name: "Frozen" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen board", projectId: frozen.id },
      owner.id,
      test.db,
    );
    await archiveProject(frozen.id, owner.id, test.db);
    await expect(
      moveTaskToBoard(task.id, { boardId: frozenBoard.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("moves multiple tasks to another board in order and preserves their data", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    const existing = await createTask(
      target.board.id,
      { columnId: target.todo.id, title: "Existing target task" },
      owner.id,
      test.db,
    );
    const label = await createLabelForBoard(source.board.id, { name: "Design" }, owner.id, test.db);
    const first = await createTask(
      source.board.id,
      {
        columnId: source.todo.id,
        title: "First move",
        description: "Details",
        priority: "high",
        complexity: "M",
        dueDate: "2026-12-01",
        labelIds: [label.id],
      },
      owner.id,
      test.db,
    );
    const second = await createTask(
      source.board.id,
      { columnId: source.inProgress.id, title: "Second move" },
      owner.id,
      test.db,
    );
    await createSubtask(first.id, "Follow-up", owner.id, test.db);
    await createComment({ taskId: first.id }, { body: "Carry this comment" }, owner.id, test.db);

    const movedTaskIds = await moveTasksToBoard(
      { taskIds: [second.id, first.id], boardId: target.board.id },
      owner.id,
      test.db,
    );

    expect(movedTaskIds).toEqual([second.id, first.id]);
    const targetDetail = await getBoardDetail(target.board.id, owner.id, test.db);
    expect(getOrderedTaskIds(targetDetail.tasks, target.todo.id)).toEqual([
      existing.id,
      second.id,
      first.id,
    ]);
    expect(targetDetail.tasks.find((task) => task.id === first.id)).toMatchObject({
      boardId: target.board.id,
      columnId: target.todo.id,
      position: 2,
      title: "First move",
      description: "Details",
      priority: "high",
      complexity: "M",
      dueDate: "2026-12-01",
      labelIds: [label.id],
      subtaskCount: 1,
      commentCount: 1,
    });
    expect(targetDetail.tasks.find((task) => task.id === second.id)).toMatchObject({
      boardId: target.board.id,
      columnId: target.todo.id,
      position: 1,
      labelIds: [],
    });
    expect((await getBoardDetail(source.board.id, owner.id, test.db)).tasks).toEqual([]);
  });

  it("stamps completion when a bulk move lands in a completion column", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    await updateColumn(target.todo.id, { isDone: true }, owner.id, test.db);
    const first = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "One" },
      owner.id,
      test.db,
    );
    const second = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Two" },
      owner.id,
      test.db,
    );

    await moveTasksToBoard(
      { taskIds: [first.id, second.id], boardId: target.board.id },
      owner.id,
      test.db,
    );

    const targetDetail = await getBoardDetail(target.board.id, owner.id, test.db);
    expect(targetDetail.tasks.map((task) => task.completedAt !== null)).toEqual([true, true]);
  });

  it("rejects a bulk move atomically when one task is invalid", async () => {
    const source = await makeBoard("Source");
    const target = await makeBoard("Target");
    const task = await createTask(
      source.board.id,
      { columnId: source.todo.id, title: "Stay put" },
      owner.id,
      test.db,
    );

    await expect(
      moveTasksToBoard(
        { taskIds: [task.id, randomUUID()], boardId: target.board.id },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect((await getBoardDetail(source.board.id, owner.id, test.db)).tasks).toHaveLength(1);
    expect((await getBoardDetail(target.board.id, owner.id, test.db)).tasks).toEqual([]);

    const theirs = await makeBoard("Theirs", other.id);
    await expect(
      moveTasksToBoard({ taskIds: [task.id], boardId: theirs.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });

    const sketch = await createBoard({ name: "Sketch", type: "whiteboard" }, owner.id, test.db);
    await expect(
      moveTasksToBoard({ taskIds: [task.id], boardId: sketch.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      moveTasksToBoard({ taskIds: [task.id], boardId: source.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      moveTasksToBoard(
        { taskIds: [task.id, task.id], boardId: target.board.id },
        owner.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 400 });

    const frozenProject = await createProject({ name: "Frozen bulk" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen bulk board", projectId: frozenProject.id },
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
    await archiveProject(frozenProject.id, owner.id, test.db);
    await expect(
      moveTasksToBoard({ taskIds: [frozenTask.id], boardId: target.board.id }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("bulk task deletion", () => {
  it("deletes multiple tasks and their children while keeping unrelated tasks", async () => {
    const { board, todo } = await makeBoard("Bulk delete");
    const kept = await createTask(
      board.id,
      { columnId: todo.id, title: "Keep me" },
      owner.id,
      test.db,
    );
    const label = await createLabelForBoard(board.id, { name: "Design" }, owner.id, test.db);
    const first = await createTask(
      board.id,
      { columnId: todo.id, title: "Delete first", labelIds: [label.id] },
      owner.id,
      test.db,
    );
    const second = await createTask(
      board.id,
      { columnId: todo.id, title: "Delete second" },
      owner.id,
      test.db,
    );
    await createSubtask(first.id, "Child", owner.id, test.db);
    await createComment({ taskId: first.id }, { body: "Comment" }, owner.id, test.db);

    const deleted = await deleteTasks({ taskIds: [first.id, second.id] }, owner.id, test.db);

    expect(deleted).toEqual([first.id, second.id]);
    const remaining = await getBoardDetail(board.id, owner.id, test.db);
    expect(remaining.tasks.map((task) => task.id)).toEqual([kept.id]);
    expect(await test.db.select().from(subtasks)).toEqual([]);
    expect(await test.db.select().from(comments)).toEqual([]);
    expect(await test.db.select().from(taskLabels)).toEqual([]);
  });

  it("rejects invalid bulk delete requests without deleting anything", async () => {
    const { board, todo } = await makeBoard("Bulk delete invalid");
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Stay" },
      owner.id,
      test.db,
    );
    const otherBoard = await makeBoard("Other", other.id);
    const foreign = await createTask(
      otherBoard.board.id,
      { columnId: otherBoard.todo.id, title: "Foreign" },
      other.id,
      test.db,
    );

    await expect(deleteTasks({ taskIds: [] }, owner.id, test.db)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      deleteTasks({ taskIds: [task.id, task.id] }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      deleteTasks({ taskIds: [task.id, randomUUID()] }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      deleteTasks({ taskIds: [task.id, foreign.id] }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    expect((await getBoardDetail(board.id, owner.id, test.db)).tasks.map((row) => row.id)).toEqual([
      task.id,
    ]);

    const frozen = await createProject({ name: "Frozen delete" }, owner.id, test.db);
    const frozenBoard = await createBoard(
      { name: "Frozen delete board", projectId: frozen.id },
      owner.id,
      test.db,
    );
    const frozenDetail = await getBoardDetail(frozenBoard.id, owner.id, test.db);
    const frozenTask = await createTask(
      frozenBoard.id,
      { columnId: frozenDetail.columns[0]!.id, title: "Frozen" },
      owner.id,
      test.db,
    );
    await archiveProject(frozen.id, owner.id, test.db);
    await expect(
      deleteTasks({ taskIds: [frozenTask.id] }, owner.id, test.db),
    ).rejects.toMatchObject({ status: 409 });
    expect((await getBoardDetail(frozenBoard.id, owner.id, test.db)).tasks).toHaveLength(1);
  });
});

describe("subtasks, comments, and labels", () => {
  it("creates, updates, and orders subtasks", async () => {
    const { board, todo } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Task" },
      owner.id,
      test.db,
    );
    const first = await createSubtask(task.id, "First", owner.id, test.db);
    const second = await createSubtask(task.id, "Second", owner.id, test.db);

    expect([first.position, second.position]).toEqual([0, 1]);
    const updated = await updateSubtask(first.id, { completed: true }, owner.id, test.db);
    expect(updated.completed).toBe(true);

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.subtasks.map((item) => item.completed)).toEqual([true, false]);
    expect(detail.subtaskCount).toBe(2);
    expect(detail.subtaskDoneCount).toBe(1);
  });

  it("creates comments with a default author", async () => {
    const { board, todo } = await makeBoard();
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Task" },
      owner.id,
      test.db,
    );
    const comment = await createComment({ taskId: task.id }, { body: "Hello" }, owner.id, test.db);
    expect(comment.author).toBe("You");

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.comments).toHaveLength(1);
    expect(detail.commentCount).toBe(1);
  });

  it("enforces unique label names per project", async () => {
    const { board } = await makeBoard();
    await createLabelForBoard(board.id, { name: "Design" }, owner.id, test.db);
    await expect(
      createLabelForBoard(board.id, { name: "Design" }, owner.id, test.db),
    ).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe("global and project labels", () => {
  it("creates, lists, updates, and deletes global labels with unique names", async () => {
    const label = await createLabel(
      owner.id,
      { name: "Global", color: "sky", scope: "global" },
      test.db,
    );
    expect(label).toMatchObject({ name: "Global", color: "sky", boardId: null, projectId: null });

    await expect(
      createLabel(owner.id, { name: "Global", scope: "global" }, test.db),
    ).rejects.toMatchObject({ status: 409 });

    expect((await listGlobalLabels(owner.id, test.db)).map((item) => item.name)).toEqual([
      "Global",
    ]);

    const renamed = await updateLabel(label.id, { name: "Global renamed" }, owner.id, test.db);
    expect(renamed.name).toBe("Global renamed");

    await deleteLabel(label.id, owner.id, test.db);
    expect(await listGlobalLabels(owner.id, test.db)).toEqual([]);
  });

  it("keeps project labels inside their project and allows equal names elsewhere", async () => {
    const alpha = await createProject({ name: "Alpha" }, owner.id, test.db);
    const beta = await createProject({ name: "Beta" }, owner.id, test.db);

    const label = await createLabel(
      owner.id,
      { name: "Design", scope: "project", projectId: alpha.id },
      test.db,
    );
    expect(label).toMatchObject({ projectId: alpha.id, boardId: null });

    // The same name is fine in another project and at the global level.
    await createLabel(owner.id, { name: "Design", scope: "project", projectId: beta.id }, test.db);
    await createLabel(owner.id, { name: "Design", scope: "global" }, test.db);

    // But not twice inside one project.
    await expect(
      createLabel(owner.id, { name: "Design", scope: "project", projectId: alpha.id }, test.db),
    ).rejects.toMatchObject({ status: 409 });

    expect((await listProjectLabels(alpha.id, owner.id, test.db)).map((item) => item.name)).toEqual(
      ["Design"],
    );
    expect(await listProjectLabels(beta.id, owner.id, test.db)).toHaveLength(1);
  });

  it("exposes global and project labels in a space's context", async () => {
    const project = await createProject({ name: "Shared" }, owner.id, test.db);
    const boardA = await createBoard({ name: "A", projectId: project.id }, owner.id, test.db);
    const boardB = await createBoard({ name: "B", projectId: project.id }, owner.id, test.db);
    const otherProject = await createProject({ name: "Other" }, owner.id, test.db);
    const boardC = await createBoard({ name: "C", projectId: otherProject.id }, owner.id, test.db);

    await createLabel(owner.id, { name: "Global", scope: "global" }, test.db);
    await createLabel(
      owner.id,
      { name: "Project", scope: "project", projectId: project.id },
      test.db,
    );
    await createLabel(
      owner.id,
      { name: "Other project", scope: "project", projectId: otherProject.id },
      test.db,
    );

    const detailA = await getBoardDetail(boardA.id, owner.id, test.db);
    expect(detailA.labels.map((item) => item.name).sort()).toEqual(["Global", "Project"]);

    // Both spaces of the project see the same labels.
    const detailB = await getBoardDetail(boardB.id, owner.id, test.db);
    expect(detailB.labels.map((item) => item.name).sort()).toEqual(["Global", "Project"]);

    // Unrelated projects never see each other's labels.
    const detailC = await getBoardDetail(boardC.id, owner.id, test.db);
    expect(detailC.labels.map((item) => item.name).sort()).toEqual(["Global", "Other project"]);
  });

  it("retains labels on task moves within a project and drops foreign ones across projects", async () => {
    const project = await createProject({ name: "From" }, owner.id, test.db);
    const otherProject = await createProject({ name: "To" }, owner.id, test.db);
    const source = await createBoard({ name: "Source", projectId: project.id }, owner.id, test.db);
    const sameProjectTarget = await createBoard(
      { name: "Target", projectId: project.id },
      owner.id,
      test.db,
    );
    const crossProjectTarget = await createBoard(
      { name: "Far", projectId: otherProject.id },
      owner.id,
      test.db,
    );

    const global = await createLabel(owner.id, { name: "Global", scope: "global" }, test.db);
    const projectLabel = await createLabel(
      owner.id,
      { name: "Local", scope: "project", projectId: project.id },
      test.db,
    );

    const sourceDetail = await getBoardDetail(source.id, owner.id, test.db);
    const task = await createTask(
      source.id,
      {
        columnId: sourceDetail.columns[0]!.id,
        title: "Traveler",
        labelIds: [global.id, projectLabel.id],
      },
      owner.id,
      test.db,
    );

    // Inside the same project both labels travel with the task.
    const movedWithin = await moveTaskToBoard(
      task.id,
      { boardId: sameProjectTarget.id },
      owner.id,
      test.db,
    );
    expect(movedWithin.labelIds.sort()).toEqual([global.id, projectLabel.id].sort());

    // Moving to another project keeps the global label and drops the project one.
    const movedAcross = await moveTaskToBoard(
      task.id,
      { boardId: crossProjectTarget.id },
      owner.id,
      test.db,
    );
    expect(movedAcross.labelIds).toEqual([global.id]);
  });
});

describe("board deletion and dashboard stats", () => {
  it("cascades board deletion to every child row", async () => {
    const { board, todo } = await makeBoard();
    const label = await createLabelForBoard(board.id, { name: "Ops" }, owner.id, test.db);
    const task = await createTask(
      board.id,
      { columnId: todo.id, title: "Task", labelIds: [label.id] },
      owner.id,
      test.db,
    );
    await createSubtask(task.id, "Child", owner.id, test.db);
    await createComment({ taskId: task.id }, { body: "Comment" }, owner.id, test.db);

    await deleteBoard(board.id, owner.id, test.db);

    expect(await test.db.select().from(boards).where(eq(boards.id, board.id))).toEqual([]);
    expect(await test.db.select().from(columns).where(eq(columns.boardId, board.id))).toEqual([]);
    expect(await test.db.select().from(tasks).where(eq(tasks.boardId, board.id))).toEqual([]);
    // Project labels outlive the space; only legacy board-scoped rows cascade.
    expect(await test.db.select().from(labels).where(eq(labels.id, label.id))).toHaveLength(1);
    expect(await test.db.select().from(labels).where(eq(labels.boardId, board.id))).toEqual([]);
    expect(await test.db.select().from(taskLabels).where(eq(taskLabels.taskId, task.id))).toEqual(
      [],
    );
    expect(await test.db.select().from(subtasks).where(eq(subtasks.taskId, task.id))).toEqual([]);
    expect(await test.db.select().from(comments).where(eq(comments.taskId, task.id))).toEqual([]);
  });

  it("computes real dashboard totals from the database", async () => {
    const { board, todo, done } = await makeBoard();
    const today = todayIso();
    const yesterday = addDaysIso(today, -1);
    const tomorrow = addDaysIso(today, 1);

    const overdueTask = await createTask(
      board.id,
      {
        columnId: todo.id,
        title: "Overdue",
        dueDate: yesterday,
        priority: "urgent",
        complexity: "XS",
      },
      owner.id,
      test.db,
    );
    const dueSoonTask = await createTask(
      board.id,
      {
        columnId: todo.id,
        title: "Due soon",
        dueDate: tomorrow,
        priority: "high",
        complexity: "M",
      },
      owner.id,
      test.db,
    );
    await createTask(
      board.id,
      { columnId: done.id, title: "Done", priority: "low" },
      owner.id,
      test.db,
    );

    const stats = await getDashboardData(owner.id, test.db);
    expect(stats.totals).toMatchObject({
      tasks: 3,
      open: 2,
      done: 1,
      overdue: 1,
      dueSoon: 1,
      completedLast7Days: 1,
      boards: 1,
      totalEffort: 4,
      unestimatedTasks: 1,
    });
    expect(stats.priorityCounts).toMatchObject({ urgent: 1, high: 1, low: 1 });
    expect(stats.sizeCounts).toMatchObject({ XS: 1, S: 0, M: 1, L: 0, XL: 0 });
    expect(stats.effortPointsBySize).toMatchObject({ XS: 1, S: 0, M: 3, L: 0, XL: 0 });
    expect(stats.boardStats[0]).toMatchObject({
      total: 3,
      open: 2,
      done: 1,
      overdue: 1,
    });
    expect(stats.upcoming.map((task) => task.title)).toEqual(["Overdue", "Due soon"]);

    await updateTask(dueSoonTask.id, { complexity: "XL" }, owner.id, test.db);
    const afterUpdate = await getDashboardData(owner.id, test.db);
    expect(afterUpdate.totals.totalEffort).toBe(9);
    expect(afterUpdate.sizeCounts).toMatchObject({ XS: 1, XL: 1 });

    await deleteTask(overdueTask.id, owner.id, test.db);
    const afterDelete = await getDashboardData(owner.id, test.db);
    expect(afterDelete.totals.totalEffort).toBe(8);
    expect(afterDelete.totals.unestimatedTasks).toBe(1);
    expect(afterDelete.sizeCounts).toMatchObject({ XS: 0, XL: 1 });
  });

  it("searches task titles and descriptions", async () => {
    const { board, todo } = await makeBoard();
    await createTask(
      board.id,
      {
        columnId: todo.id,
        title: "Launch pricing page",
        description: "Compare plans",
      },
      owner.id,
      test.db,
    );
    await createTask(
      board.id,
      { columnId: todo.id, title: "Unrelated", description: "Nothing here" },
      owner.id,
      test.db,
    );

    expect((await searchTasks(owner.id, "pricing", 10, test.db)).map((item) => item.title)).toEqual(
      ["Launch pricing page"],
    );
    expect((await searchTasks(owner.id, "compare", 10, test.db)).map((item) => item.title)).toEqual(
      ["Launch pricing page"],
    );
    expect(await searchTasks(owner.id, "   ", 10, test.db)).toEqual([]);
  });

  it("matches LIKE wildcards literally", async () => {
    const { board, todo } = await makeBoard();
    for (const title of ["50% done", "snake_case", "back\\slash", "Plain"]) {
      await createTask(board.id, { columnId: todo.id, title }, owner.id, test.db);
    }
    const titles = async (query: string) =>
      (await searchTasks(owner.id, query, 10, test.db)).map((item) => item.title);

    expect(await titles("%")).toEqual(["50% done"]);
    expect(await titles("_")).toEqual(["snake_case"]);
    expect(await titles("\\")).toEqual(["back\\slash"]);
  });
});

describe("workspace isolation", () => {
  it("keeps boards and their contents hidden from other accounts", async () => {
    const mine = await makeBoard("Mine");
    const theirs = await makeBoard("Theirs", other.id);

    expect((await listBoards(owner.id, test.db)).map((row) => row.name)).toEqual(["Mine"]);
    expect((await listBoards(other.id, test.db)).map((row) => row.name)).toEqual(["Theirs"]);

    await expect(getBoardDetail(mine.board.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      updateBoard(mine.board.id, { name: "Stolen" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(deleteBoard(mine.board.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });

    const original = await getBoardDetail(mine.board.id, owner.id, test.db);
    expect(original.board.name).toBe("Mine");
    expect(theirs.board.id).not.toBe(mine.board.id);
  });

  it("rejects cross-account access to columns, tasks, labels, subtasks, and comments", async () => {
    const mine = await makeBoard("Mine");
    const theirs = await makeBoard("Theirs", other.id);
    const task = await createTask(
      mine.board.id,
      { columnId: mine.todo.id, title: "Private task" },
      owner.id,
      test.db,
    );
    const label = await createLabelForBoard(
      mine.board.id,
      { name: "Private label" },
      owner.id,
      test.db,
    );
    const subtask = await createSubtask(task.id, "Private subtask", owner.id, test.db);
    const comment = await createComment(
      { taskId: task.id },
      { body: "Private comment" },
      owner.id,
      test.db,
    );

    await expect(
      createColumn(mine.board.id, { name: "Invader" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      updateColumn(mine.todo.id, { name: "Stolen" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(deleteColumn(mine.todo.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      reorderColumns(
        mine.board.id,
        mine.detail.columns.map((column) => column.id),
        other.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      createTask(mine.board.id, { columnId: mine.todo.id, title: "Invader" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      createTask(
        theirs.board.id,
        { columnId: mine.todo.id, title: "Borrowed column" },
        other.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(getTaskDetail(task.id, other.id, test.db)).rejects.toMatchObject({ status: 404 });
    await expect(updateTask(task.id, { title: "Stolen" }, other.id, test.db)).rejects.toMatchObject(
      { status: 404 },
    );
    await expect(deleteTask(task.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(duplicateTask(task.id, other.id, test.db)).rejects.toMatchObject({ status: 404 });
    await expect(
      reorderTasks(
        mine.board.id,
        {
          columns: mine.detail.columns.map((column) => ({
            columnId: column.id,
            taskIds: column.id === mine.todo.id ? [task.id] : [],
          })),
        },
        other.id,
        test.db,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      createLabelForBoard(mine.board.id, { name: "Invader" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      updateLabel(label.id, { name: "Stolen" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(deleteLabel(label.id, other.id, test.db)).rejects.toMatchObject({ status: 404 });

    await expect(createSubtask(task.id, "Invader", other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      updateSubtask(subtask.id, { completed: true }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(deleteSubtask(subtask.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });

    await expect(
      createComment({ taskId: task.id }, { body: "Invader" }, other.id, test.db),
    ).rejects.toMatchObject({ status: 404 });
    await expect(deleteComment(comment.id, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.title).toBe("Private task");
    expect(detail.subtasks.map((item) => item.title)).toEqual(["Private subtask"]);
    expect(detail.comments.map((item) => item.body)).toEqual(["Private comment"]);
  });

  it("scopes search and dashboard data to the signed-in account", async () => {
    const mine = await makeBoard("Mine");
    const theirs = await makeBoard("Theirs", other.id);
    await createTask(
      mine.board.id,
      { columnId: mine.todo.id, title: "Private launch plan" },
      owner.id,
      test.db,
    );
    await createTask(
      theirs.board.id,
      { columnId: theirs.todo.id, title: "Other launch plan" },
      other.id,
      test.db,
    );

    expect((await searchTasks(owner.id, "launch", 10, test.db)).map((item) => item.title)).toEqual([
      "Private launch plan",
    ]);
    expect((await searchTasks(other.id, "launch", 10, test.db)).map((item) => item.title)).toEqual([
      "Other launch plan",
    ]);

    const ownerStats = await getDashboardData(owner.id, test.db);
    expect(ownerStats.totals).toMatchObject({ tasks: 1, boards: 1 });
    expect(ownerStats.boardStats.map((board) => board.name)).toEqual(["Mine"]);

    const otherStats = await getDashboardData(other.id, test.db);
    expect(otherStats.totals).toMatchObject({ tasks: 1, boards: 1 });
    expect(otherStats.boardStats.map((board) => board.name)).toEqual(["Theirs"]);
  });

  it("never exposes unowned legacy rows to a registered account", async () => {
    const legacyId = randomUUID();
    await test.db.insert(boards).values({
      id: legacyId,
      ownerId: null,
      name: "Unowned legacy board",
    });

    expect(await listBoards(owner.id, test.db)).toEqual([]);
    expect(await listBoards(other.id, test.db)).toEqual([]);
    await expect(getBoardDetail(legacyId, owner.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
    await expect(getBoardDetail(legacyId, other.id, test.db)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("calendar data", () => {
  it("returns every workspace task with its columns and labels", async () => {
    const { board, todo, done } = await makeBoard("Calendar board");
    const label = await createLabelForBoard(
      board.id,
      { name: "Design", color: "violet" },
      owner.id,
      test.db,
    );
    const scheduled = await createTask(
      board.id,
      {
        columnId: todo.id,
        title: "Scheduled task",
        dueDate: "2026-06-15",
        labelIds: [label.id],
      },
      owner.id,
      test.db,
    );
    const completed = await createTask(
      board.id,
      {
        columnId: done.id,
        title: "Completed task",
        dueDate: "2026-06-10",
      },
      owner.id,
      test.db,
    );
    const unscheduled = await createTask(
      board.id,
      { columnId: todo.id, title: "Unscheduled task" },
      owner.id,
      test.db,
    );

    const data = await getCalendarData(owner.id, test.db);
    expect(data.boards.map((item) => item.name)).toEqual(["Calendar board"]);
    expect(data.columns.filter((column) => column.boardId === board.id)).toHaveLength(5);
    expect(data.labels.map((item) => item.name)).toEqual(["Design"]);
    expect(data.tasks.map((item) => item.id).sort()).toEqual(
      [scheduled.id, completed.id, unscheduled.id].sort(),
    );
    expect(data.tasks.find((item) => item.id === scheduled.id)).toMatchObject({
      dueDate: "2026-06-15",
      labelIds: [label.id],
    });
    expect(data.tasks.find((item) => item.id === unscheduled.id)?.dueDate).toBeNull();
  });

  it("scopes calendar data to the signed-in account", async () => {
    const mine = await makeBoard("Mine");
    const theirs = await makeBoard("Theirs", other.id);
    await createTask(
      mine.board.id,
      { columnId: mine.todo.id, title: "My task", dueDate: "2026-06-15" },
      owner.id,
      test.db,
    );
    await createTask(
      theirs.board.id,
      { columnId: theirs.todo.id, title: "Their task", dueDate: "2026-06-15" },
      other.id,
      test.db,
    );

    const mineData = await getCalendarData(owner.id, test.db);
    expect(mineData.boards.map((item) => item.name)).toEqual(["Mine"]);
    expect(mineData.tasks.map((item) => item.title)).toEqual(["My task"]);

    const theirData = await getCalendarData(other.id, test.db);
    expect(theirData.boards.map((item) => item.name)).toEqual(["Theirs"]);
    expect(theirData.tasks.map((item) => item.title)).toEqual(["Their task"]);
  });
});

describe("handleRouteError", () => {
  it("maps ApiError to its status and message", async () => {
    const response = handleRouteError(new ApiError("Nope", 418));
    expect(response.status).toBe(418);
    expect(await response.json()).toEqual({ error: "Nope" });
  });

  it("maps validation errors to 422 with the first message per field", async () => {
    const result = z
      .object({ name: z.string().min(1, "Name is required"), age: z.number() })
      .safeParse({ name: "", age: "x" });
    const response = handleRouteError(result.error);
    expect(response.status).toBe(422);
    const body = (await response.json()) as {
      error: string;
      fieldErrors: Record<string, string>;
    };
    expect(body.error).toBe("Name is required");
    expect(Object.keys(body.fieldErrors).sort()).toEqual(["age", "name"]);
    expect(body.fieldErrors.name).toBe("Name is required");
  });

  it("hides unexpected errors behind a generic 500", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = handleRouteError(new Error("database password leaked"));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string };
    expect(body.error).not.toContain("password");
    expect(spy).toHaveBeenCalled();
  });
});
