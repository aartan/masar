import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { exportWorkspace } from "@/backup/export";
import { parseBackup, summarizeBackup } from "@/backup/format";
import * as schema from "@/db/schema";
import { createTestDatabase, createTestUser, type TestDatabase } from "./helpers/test-db";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await test.close();
});

beforeEach(async () => {
  await test.client.execute("delete from task_labels");
  await test.client.execute("delete from comments");
  await test.client.execute("delete from subtasks");
  await test.client.execute("delete from task_images");
  await test.client.execute("delete from tasks");
  await test.client.execute("delete from labels");
  await test.client.execute("delete from columns");
  await test.client.execute("delete from notes");
  await test.client.execute("delete from whiteboards");
  await test.client.execute("delete from boards");
  await test.client.execute("delete from folders");
  await test.client.execute("delete from projects");
});

describe("exportWorkspace", () => {
  it("exports every workspace table with ids and timestamps preserved", async () => {
    const { id: ownerId } = await createTestUser(test.db);
    const now = Date.now();

    await test.db.insert(schema.projects).values({
      id: "project-a",
      ownerId,
      name: "Alpha",
      description: "Desc",
      position: 0,
      archived: false,
      archivedAt: null,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.folders).values({
      id: "folder-a",
      ownerId,
      projectId: "project-a",
      parentId: null,
      name: "Folder",
      position: 0,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.boards).values({
      id: "board-a",
      ownerId,
      projectId: "project-a",
      folderId: null,
      type: "kanban",
      name: "Board",
      position: 0,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.boards).values({
      id: "board-wb",
      ownerId,
      projectId: "project-a",
      folderId: null,
      type: "whiteboard",
      name: "Whiteboard",
      position: 1,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.boards).values({
      id: "board-note",
      ownerId,
      projectId: "project-a",
      folderId: null,
      type: "note",
      name: "Note",
      position: 2,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.columns).values({
      id: "column-a",
      boardId: "board-a",
      name: "To do",
      position: 0,
      isDone: false,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.labels).values({
      id: "label-a",
      boardId: "board-a",
      name: "Bug",
      color: "red",
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.tasks).values({
      id: "task-a",
      code: "K7F291",
      boardId: "board-a",
      columnId: "column-a",
      title: "Task",
      priority: "none",
      complexity: "M",
      position: 0,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.taskLabels).values({ taskId: "task-a", labelId: "label-a" });
    await test.db.insert(schema.subtasks).values({
      id: "subtask-a",
      taskId: "task-a",
      title: "Sub",
      position: 0,
      createdAt: new Date(1_000),
    });
    await test.db.insert(schema.comments).values({
      id: "comment-a",
      taskId: "task-a",
      body: "Body",
      edited: true,
      createdAt: new Date(1_000),
    });
    await test.db.insert(schema.taskImages).values({
      id: "image-a",
      taskId: "task-a",
      url: "data:image/png;base64,AAAA",
      name: "shot.png",
      position: 0,
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.whiteboards).values({
      boardId: "board-wb",
      scene: "{}",
      updatedAt: new Date(2_000),
    });
    await test.db.insert(schema.notes).values({
      boardId: "board-note",
      document: "[]",
      format: "rich",
      updatedAt: new Date(2_000),
    });

    const exported = await exportWorkspace(test.client, new Date(now));
    const backup = parseBackup(exported);

    expect(backup.format).toBe("masar-backup");
    expect(backup.version).toBe(1);
    expect(backup.app).toMatchObject({ name: "masar", version: "unknown" });

    expect(backup.workspace.projects).toEqual([
      expect.objectContaining({
        id: "project-a",
        name: "Alpha",
        description: "Desc",
        archived: false,
        archived_at: null,
        created_at: 1_000,
        updated_at: 2_000,
      }),
    ]);
    expect(backup.workspace.folders).toEqual([
      expect.objectContaining({
        id: "folder-a",
        project_id: "project-a",
        parent_id: null,
        created_at: 1_000,
        updated_at: 2_000,
      }),
    ]);
    expect(backup.workspace.boards[0]).toMatchObject({
      id: "board-a",
      type: "kanban",
      created_at: 1_000,
    });
    expect(backup.workspace.columns[0]).toMatchObject({ id: "column-a", is_done: false });
    expect(backup.workspace.tasks[0]).toMatchObject({
      id: "task-a",
      code: "K7F291",
      complexity: "M",
      completed_at: null,
      created_at: 1_000,
    });
    expect(backup.workspace.task_labels).toEqual([{ task_id: "task-a", label_id: "label-a" }]);
    expect(backup.workspace.subtasks[0]).toMatchObject({ id: "subtask-a", completed: false });
    expect(backup.workspace.comments[0]).toMatchObject({
      id: "comment-a",
      author: "You",
      edited: true,
    });
    expect(backup.workspace.task_images[0]).toMatchObject({
      id: "image-a",
      url: "data:image/png;base64,AAAA",
    });
    expect(backup.workspace.whiteboards[0]).toEqual({
      id: "board-wb",
      board_id: "board-wb",
      scene: "{}",
      updated_at: 2_000,
    });
    expect(backup.workspace.notes[0]).toEqual({
      id: "board-note",
      board_id: "board-note",
      document: "[]",
      format: "rich",
      markdown: null,
      updated_at: 2_000,
    });
    expect(summarizeBackup(backup)).toEqual({
      projects: 1,
      folders: 1,
      boards: 3,
      columns: 1,
      labels: 1,
      tasks: 1,
      taskLabels: 1,
      taskDependencies: 0,
      subtasks: 1,
      comments: 1,
      taskImages: 1,
      whiteboards: 1,
      notes: 1,
    });
  });

  it("exports an empty workspace", async () => {
    const exported = await exportWorkspace(test.client);
    const backup = parseBackup(exported);
    expect(summarizeBackup(backup)).toEqual({
      projects: 0,
      folders: 0,
      boards: 0,
      columns: 0,
      labels: 0,
      tasks: 0,
      taskLabels: 0,
      taskDependencies: 0,
      subtasks: 0,
      comments: 0,
      taskImages: 0,
      whiteboards: 0,
      notes: 0,
    });
  });
});
