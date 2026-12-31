import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { projectMemberships, projectUserProfiles } from "@/db/schema";
import { refreshProjectAssignmentDirectory, resolveTaskAssignee } from "@/lib/server/assignees";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { forgetMember, refreshProjectMembers } from "@/lib/server/collaboration";
import type { CollaborationClient } from "@/lib/server/premium-collaboration";
import { createProject } from "@/lib/server/projects";
import {
  createTask,
  duplicateTask,
  getTaskDetail,
  moveTaskToBoard,
  updateTask,
} from "@/lib/server/tasks";
import type { TestDatabase } from "./helpers/test-db";
import { createTestDatabase, createTestUser } from "./helpers/test-db";

let test: TestDatabase;
let owner: { id: string; name: string; email: string };
let editor: { id: string; name: string; email: string };
let outsider: { id: string; name: string; email: string };

beforeAll(async () => {
  test = await createTestDatabase();
  owner = await createTestUser(test.db, { name: "Owner", email: "owner@assignment.test" });
  editor = await createTestUser(test.db, { name: "Editor", email: "editor@assignment.test" });
  outsider = await createTestUser(test.db, {
    name: "Outsider",
    email: "outsider@assignment.test",
  });
});

afterAll(async () => {
  await test.close();
});

afterEach(() => {
  delete process.env.MASAR_SYNC_USER_ID;
});

beforeEach(async () => {
  await test.client.execute("delete from project_user_profiles");
  await test.client.execute("delete from project_memberships");
  await test.client.execute("delete from boards");
  await test.client.execute("delete from projects");
});

async function makeTask() {
  const project = await createProject({ name: "Shared" }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const detail = await getBoardDetail(board.id, owner.id, test.db);
  const column = detail.columns.find((item) => item.name === "To Do")!;
  const task = await createTask(
    board.id,
    { columnId: column.id, title: "Task" },
    owner.id,
    test.db,
  );
  await test.db.insert(projectMemberships).values([
    {
      projectId: project.id,
      userId: owner.id,
      role: "owner",
      name: owner.name,
      email: owner.email,
    },
    {
      projectId: project.id,
      userId: editor.id,
      role: "editor",
      name: editor.name,
      email: editor.email,
    },
  ]);
  await test.db.insert(projectUserProfiles).values([
    { projectId: project.id, userId: owner.id, name: owner.name },
    { projectId: project.id, userId: editor.id, name: editor.name },
  ]);
  return { project, board, column, task };
}

describe("task assignment storage", () => {
  it("adds a nullable assignee_id column without a foreign key", async () => {
    const columns = await test.client.execute("pragma table_info(tasks)");
    const assigneeId = columns.rows.find((row) => row.name === "assignee_id");

    expect(assigneeId).toBeDefined();
    expect(Number(assigneeId?.notnull ?? 1)).toBe(0);

    const foreignKeys = await test.client.execute("pragma foreign_key_list(tasks)");
    expect(foreignKeys.rows.some((row) => row.from === "assignee_id")).toBe(false);
  });
});

describe("task assignment writes", () => {
  it("assigns and reassigns a task to an active collaborator", async () => {
    const { project, task } = await makeTask();

    const assigned = await updateTask(task.id, { assigneeId: editor.id }, owner.id, test.db);
    expect(assigned.assigneeId).toBe(editor.id);
    expect(assigned.assignee).toEqual({ id: editor.id, name: editor.name, status: "active" });

    const unassigned = await updateTask(task.id, { assigneeId: null }, owner.id, test.db);
    expect(unassigned.assigneeId).toBeNull();
    expect(unassigned.assignee).toBeNull();
    expect(project.id).toBeTruthy();
  });

  it("rejects assigning a task to someone who is not an active member", async () => {
    const { task } = await makeTask();

    await expect(
      updateTask(task.id, { assigneeId: outsider.id }, owner.id, test.db),
    ).rejects.toThrow(/active collaborator/i);
  });

  it("preserves a former assignee while allowing unrelated edits", async () => {
    const { project, task } = await makeTask();
    await updateTask(task.id, { assigneeId: editor.id }, owner.id, test.db);
    await test.db.delete(projectMemberships);
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: owner.id,
      role: "owner",
      name: owner.name,
      email: owner.email,
    });

    const updated = await updateTask(task.id, { title: "Renamed" }, owner.id, test.db);

    expect(updated.title).toBe("Renamed");
    expect(updated.assigneeId).toBe(editor.id);
    expect(updated.assignee).toEqual({ id: editor.id, name: editor.name, status: "former" });
  });

  it("rejects reassigning to a former collaborator until they rejoin", async () => {
    const { project, task } = await makeTask();
    await test.db.insert(projectUserProfiles).values({
      projectId: project.id,
      userId: outsider.id,
      name: outsider.name,
      deleted: false,
    });

    await expect(
      updateTask(task.id, { assigneeId: outsider.id }, owner.id, test.db),
    ).rejects.toThrow(/active collaborator/i);
  });

  it("blocks a viewer from changing the assignee", async () => {
    const { project, task } = await makeTask();
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: outsider.id,
      role: "viewer",
      name: outsider.name,
      email: outsider.email,
    });
    process.env.MASAR_SYNC_USER_ID = outsider.id;

    await expect(updateTask(task.id, { assigneeId: owner.id }, owner.id, test.db)).rejects.toThrow(
      /Viewers/,
    );
  });

  it("duplicates a task unassigned and preserves assignment across project moves", async () => {
    const { project, task } = await makeTask();
    await updateTask(task.id, { assigneeId: editor.id }, owner.id, test.db);

    const copy = await duplicateTask(task.id, owner.id, test.db);
    expect(copy.assigneeId).toBeNull();

    const otherProject = await createProject({ name: "Destination" }, owner.id, test.db);
    const otherBoard = await createBoard(
      { name: "Destination board", projectId: otherProject.id },
      owner.id,
      test.db,
    );
    await test.db.insert(projectMemberships).values({
      projectId: otherProject.id,
      userId: owner.id,
      role: "owner",
      name: owner.name,
      email: owner.email,
    });
    await test.db.insert(projectUserProfiles).values({
      projectId: otherProject.id,
      userId: owner.id,
      name: owner.name,
    });

    const moved = await moveTaskToBoard(task.id, { boardId: otherBoard.id }, owner.id, test.db);
    expect(moved.assigneeId).toBe(editor.id);
    expect(moved.assignee).toEqual({ id: editor.id, name: editor.name, status: "former" });
    expect(project.id).not.toBe(otherProject.id);
  });

  it("shows Deleted user for an authoritatively deleted account", async () => {
    const { project, task } = await makeTask();
    await test.db.insert(projectUserProfiles).values({
      projectId: project.id,
      userId: outsider.id,
      name: null,
      deleted: true,
    });
    // Simulate an assignment that predates the account deletion.
    await test.client.execute({
      sql: "update tasks set assignee_id = ? where id = ?",
      args: [outsider.id, task.id],
    });

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.assignee).toEqual({ id: outsider.id, name: "Deleted user", status: "deleted" });
  });
});

describe("assignment identity cache", () => {
  it("refreshes active, former and deleted identities from the server snapshot", async () => {
    const { project } = await makeTask();
    const client = {
      listAssignmentDirectory: async () => [
        { userId: owner.id, name: owner.name, status: "active" as const },
        { userId: "former-user", name: "Former Person", status: "former" as const },
        { userId: "deleted-user", name: "Should not persist", status: "deleted" as const },
      ],
    } as unknown as CollaborationClient;

    await refreshProjectAssignmentDirectory(test.db, project.id, client);

    await expect(resolveTaskAssignee(test.db, project.id, owner.id)).resolves.toEqual({
      id: owner.id,
      name: owner.name,
      status: "active",
    });
    await expect(resolveTaskAssignee(test.db, project.id, "former-user")).resolves.toEqual({
      id: "former-user",
      name: "Former Person",
      status: "former",
    });
    await expect(resolveTaskAssignee(test.db, project.id, "deleted-user")).resolves.toEqual({
      id: "deleted-user",
      name: "Deleted user",
      status: "deleted",
    });
    const rows = await test.db.select().from(projectUserProfiles);
    const deleted = rows.find((row) => row.userId === "deleted-user");
    expect(deleted?.name).toBeNull();
    expect(deleted?.deleted).toBe(true);
  });

  it("retains a member's display name when they are removed", async () => {
    const { project } = await makeTask();

    await forgetMember(test.db, project.id, editor.id);

    await expect(resolveTaskAssignee(test.db, project.id, editor.id)).resolves.toEqual({
      id: editor.id,
      name: editor.name,
      status: "former",
    });
  });

  it("becomes active again when a former member rejoins", async () => {
    const { project } = await makeTask();
    await forgetMember(test.db, project.id, editor.id);
    const client = {
      listMembers: async () => [
        {
          userId: editor.id,
          name: editor.name,
          email: editor.email,
          role: "editor" as const,
          joinedAt: new Date().toISOString(),
        },
      ],
    } as unknown as CollaborationClient;

    await refreshProjectMembers(test.db, project.id, client);

    await expect(resolveTaskAssignee(test.db, project.id, editor.id)).resolves.toEqual({
      id: editor.id,
      name: editor.name,
      status: "active",
    });
  });
});
