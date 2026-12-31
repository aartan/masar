import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

import { projectMemberships, projectUserProfiles } from "@/db/schema";
import { resolveTaskAssignee, resolveTaskAssignees } from "@/lib/server/assignees";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { forgetMember, refreshProjectMembers } from "@/lib/server/collaboration";
import type { CollaborationClient } from "@/lib/server/premium-collaboration";
import { createProject } from "@/lib/server/projects";
import {
  createTask,
  duplicateTask,
  getTaskDetail,
  getTaskDetailView,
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
  it("adds nullable assignee_id and owner_id columns without foreign keys", async () => {
    const columns = await test.client.execute("pragma table_info(tasks)");
    const assigneeId = columns.rows.find((row) => row.name === "assignee_id");
    const ownerId = columns.rows.find((row) => row.name === "owner_id");

    expect(assigneeId).toBeDefined();
    expect(ownerId).toBeDefined();
    expect(Number(assigneeId?.notnull ?? 1)).toBe(0);
    expect(Number(ownerId?.notnull ?? 1)).toBe(0);

    const foreignKeys = await test.client.execute("pragma foreign_key_list(tasks)");
    expect(foreignKeys.rows.some((row) => row.from === "assignee_id")).toBe(false);
    expect(foreignKeys.rows.some((row) => row.from === "owner_id")).toBe(false);
  });
});

describe("task assignment writes", () => {
  it("assigns and reassigns a task to an active collaborator", async () => {
    const { project, task } = await makeTask();

    const assigned = await updateTask(task.id, { assigneeId: editor.id }, owner.id, test.db);
    expect(assigned.assigneeId).toBe(editor.id);
    expect(assigned.assignee).toEqual({
      id: editor.id,
      name: editor.name,
      status: "active",
      imageUrl: null,
    });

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
    expect(updated.assignee).toEqual({
      id: editor.id,
      name: editor.name,
      status: "former",
      imageUrl: null,
    });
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
    expect(moved.assignee).toEqual({
      id: editor.id,
      name: editor.name,
      status: "former",
      imageUrl: null,
    });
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
    expect(detail.assignee).toEqual({
      id: outsider.id,
      name: "Deleted user",
      status: "deleted",
      imageUrl: null,
    });
  });
});

describe("task ownership", () => {
  it("assigns the signed-in creator as owner and resolves their active identity", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { task } = await makeTask();

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.ownerId).toBe(owner.id);
    expect(detail.owner).toEqual({
      id: owner.id,
      name: owner.name,
      status: "active",
      imageUrl: null,
    });
    expect(detail.assigneeId).toBeNull();
  });

  it("leaves tasks ownerless in the free local workspace", async () => {
    const { task } = await makeTask();

    expect(task.ownerId).toBeNull();
    expect(task.owner).toBeNull();
  });

  it("changes owner and assignee independently and allows clearing ownership", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { task } = await makeTask();

    const reassignedOwner = await updateTask(task.id, { ownerId: editor.id }, owner.id, test.db);
    expect(reassignedOwner.ownerId).toBe(editor.id);
    expect(reassignedOwner.assigneeId).toBeNull();

    const assigned = await updateTask(task.id, { assigneeId: owner.id }, owner.id, test.db);
    expect(assigned.ownerId).toBe(editor.id);
    expect(assigned.assigneeId).toBe(owner.id);

    const cleared = await updateTask(task.id, { ownerId: null }, owner.id, test.db);
    expect(cleared.ownerId).toBeNull();
    expect(cleared.owner).toBeNull();
    expect(cleared.assigneeId).toBe(owner.id);
  });

  it("rejects a new owner who is not an active collaborator", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { task } = await makeTask();

    await expect(updateTask(task.id, { ownerId: outsider.id }, owner.id, test.db)).rejects.toThrow(
      /active collaborator/i,
    );
  });

  it("blocks a viewer from changing ownership", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { project, task } = await makeTask();
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: outsider.id,
      role: "viewer",
      name: outsider.name,
      email: outsider.email,
    });
    process.env.MASAR_SYNC_USER_ID = outsider.id;

    await expect(updateTask(task.id, { ownerId: null }, owner.id, test.db)).rejects.toThrow(
      /Viewers/,
    );
  });

  it("preserves a former owner and restores active status after rejoining", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { project, task } = await makeTask();
    await updateTask(task.id, { ownerId: editor.id }, owner.id, test.db);
    await test.db.delete(projectMemberships);
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: owner.id,
      role: "owner",
      name: owner.name,
      email: owner.email,
    });

    const former = await updateTask(task.id, { title: "Renamed" }, owner.id, test.db);
    expect(former.ownerId).toBe(editor.id);
    expect(former.owner).toMatchObject({ id: editor.id, status: "former" });

    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: editor.id,
      role: "editor",
      name: editor.name,
      email: editor.email,
    });
    const rejoined = await getTaskDetail(task.id, owner.id, test.db);
    expect(rejoined.owner).toMatchObject({ id: editor.id, status: "active" });
  });

  it("keeps ownership on completion, reopening, duplication and cross-project moves", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { project, board, task } = await makeTask();
    await updateTask(task.id, { ownerId: editor.id }, owner.id, test.db);
    const detail = await getBoardDetail(board.id, owner.id, test.db);
    const done = detail.columns.find((item) => item.isDone)!;
    const todo = detail.columns.find((item) => item.name === "To Do")!;

    const completed = await updateTask(task.id, { columnId: done.id }, owner.id, test.db);
    expect(completed.ownerId).toBe(editor.id);
    const reopened = await updateTask(task.id, { columnId: todo.id }, owner.id, test.db);
    expect(reopened.ownerId).toBe(editor.id);

    const copy = await duplicateTask(task.id, owner.id, test.db);
    expect(copy.ownerId).toBe(owner.id);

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
      userId: editor.id,
      name: editor.name,
    });

    const moved = await moveTaskToBoard(task.id, { boardId: otherBoard.id }, owner.id, test.db);
    expect(moved.ownerId).toBe(editor.id);
    expect(moved.owner).toMatchObject({ id: editor.id, status: "former" });
    expect(project.id).not.toBe(otherProject.id);
  });

  it("shows Deleted user for an authoritatively deleted owner", async () => {
    process.env.MASAR_SYNC_USER_ID = owner.id;
    const { project, task } = await makeTask();
    await updateTask(task.id, { ownerId: editor.id }, owner.id, test.db);
    await test.db
      .delete(projectMemberships)
      .where(
        and(eq(projectMemberships.projectId, project.id), eq(projectMemberships.userId, editor.id)),
      );
    await test.db
      .delete(projectUserProfiles)
      .where(
        and(
          eq(projectUserProfiles.projectId, project.id),
          eq(projectUserProfiles.userId, editor.id),
        ),
      );
    await test.db.insert(projectUserProfiles).values({
      projectId: project.id,
      userId: editor.id,
      name: null,
      deleted: true,
      imageUrl: "https://images.example/stale.png",
    });

    const detail = await getTaskDetail(task.id, owner.id, test.db);
    expect(detail.owner).toEqual({
      id: editor.id,
      name: "Deleted user",
      status: "deleted",
      imageUrl: null,
    });
  });
});

describe("assignment identity cache", () => {
  it("refreshes active, former and deleted identities from the server snapshot", async () => {
    const { project } = await makeTask();
    const client = {
      listAssignmentDirectory: async () => ({
        members: [
          {
            userId: owner.id,
            name: owner.name,
            email: owner.email,
            role: "owner" as const,
            joinedAt: new Date().toISOString(),
          },
        ],
        identities: [
          { userId: owner.id, name: owner.name, status: "active" as const, imageUrl: null },
          {
            userId: "former-user",
            name: "Former Person",
            status: "former" as const,
            imageUrl: "https://images.example/former.png",
          },
          {
            userId: "deleted-user",
            name: "Should not persist",
            status: "deleted" as const,
            imageUrl: "https://images.example/deleted.png",
          },
        ],
      }),
    } as unknown as CollaborationClient;

    await refreshProjectMembers(test.db, project.id, client);

    await expect(resolveTaskAssignee(test.db, project.id, owner.id)).resolves.toEqual({
      id: owner.id,
      name: owner.name,
      status: "active",
      imageUrl: null,
    });
    await expect(resolveTaskAssignee(test.db, project.id, "former-user")).resolves.toEqual({
      id: "former-user",
      name: "Former Person",
      status: "former",
      imageUrl: "https://images.example/former.png",
    });
    await expect(resolveTaskAssignee(test.db, project.id, "deleted-user")).resolves.toEqual({
      id: "deleted-user",
      name: "Deleted user",
      status: "deleted",
      imageUrl: null,
    });
    const rows = await test.db.select().from(projectUserProfiles);
    const deleted = rows.find((row) => row.userId === "deleted-user");
    expect(deleted?.name).toBeNull();
    expect(deleted?.imageUrl).toBeNull();
    expect(deleted?.deleted).toBe(true);
  });

  it("rewrites premium-relative profile paths to the local image proxy", async () => {
    const { project } = await makeTask();
    const client = {
      listAssignmentDirectory: async () => ({
        members: [],
        identities: [
          {
            userId: owner.id,
            name: owner.name,
            status: "active" as const,
            imageUrl: "/v1/images/avatar-9",
          },
          {
            userId: "former-user",
            name: "Former Person",
            status: "former" as const,
            imageUrl: "https://images.example/external.png",
          },
          {
            userId: "deleted-user",
            name: null,
            status: "deleted" as const,
            imageUrl: "/v1/images/should-not-keep",
          },
        ],
      }),
    } as unknown as CollaborationClient;

    await refreshProjectMembers(test.db, project.id, client);

    await expect(resolveTaskAssignee(test.db, project.id, owner.id)).resolves.toMatchObject({
      imageUrl: "/api/images/avatar-9",
    });
    await expect(resolveTaskAssignee(test.db, project.id, "former-user")).resolves.toMatchObject({
      imageUrl: "https://images.example/external.png",
    });
    await expect(resolveTaskAssignee(test.db, project.id, "deleted-user")).resolves.toMatchObject({
      imageUrl: null,
    });
  });

  it("retains a member's display name when they are removed", async () => {
    const { project } = await makeTask();

    await forgetMember(test.db, project.id, editor.id);

    await expect(resolveTaskAssignee(test.db, project.id, editor.id)).resolves.toEqual({
      id: editor.id,
      name: editor.name,
      status: "former",
      imageUrl: null,
    });
  });

  it("becomes active again when a former member rejoins", async () => {
    const { project } = await makeTask();
    await forgetMember(test.db, project.id, editor.id);
    const client = {
      listAssignmentDirectory: async () => ({
        members: [
          {
            userId: editor.id,
            name: editor.name,
            email: editor.email,
            role: "editor" as const,
            joinedAt: new Date().toISOString(),
          },
        ],
        identities: [
          { userId: editor.id, name: editor.name, status: "active" as const, imageUrl: null },
        ],
      }),
    } as unknown as CollaborationClient;

    await refreshProjectMembers(test.db, project.id, client);

    await expect(resolveTaskAssignee(test.db, project.id, editor.id)).resolves.toEqual({
      id: editor.id,
      name: editor.name,
      status: "active",
      imageUrl: null,
    });
  });
});

describe("assignment loading performance", () => {
  it("returns task detail and cached assignment data in one view response", async () => {
    const { project, task } = await makeTask();
    process.env.MASAR_SYNC_USER_ID = owner.id;

    const view = await getTaskDetailView(task.id, owner.id, test.db);

    expect(view.task.id).toBe(task.id);
    expect(view.assignment.canAssign).toBe(true);
    expect(view.assignment.candidates.map((candidate) => candidate.userId)).toEqual(
      expect.arrayContaining([owner.id, editor.id]),
    );
    expect(view.assignment.identities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: owner.id, status: "active" }),
        expect.objectContaining({ userId: editor.id, status: "active" }),
      ]),
    );
    expect(project.id).toBeTruthy();
  });

  it("refreshes members and identities with one remote snapshot and coalesces concurrent triggers", async () => {
    const { project } = await makeTask();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = {
      listAssignmentDirectory: async () => {
        calls += 1;
        await gate;
        return {
          members: [
            {
              userId: owner.id,
              name: owner.name,
              email: owner.email,
              role: "owner" as const,
              joinedAt: new Date().toISOString(),
            },
          ],
          identities: [
            { userId: owner.id, name: owner.name, status: "active" as const, imageUrl: null },
            {
              userId: editor.id,
              name: editor.name,
              status: "former" as const,
              imageUrl: null,
            },
          ],
        };
      },
    } as unknown as CollaborationClient;

    const first = refreshProjectMembers(test.db, project.id, client);
    const second = refreshProjectMembers(test.db, project.id, client);
    release();
    await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(await resolveTaskAssignee(test.db, project.id, editor.id)).toEqual({
      id: editor.id,
      name: editor.name,
      status: "former",
      imageUrl: null,
    });
  });

  it("resolves multiple assignees with one identity query rather than N+1 lookups", async () => {
    const { project } = await makeTask();
    await test.db.insert(projectUserProfiles).values({
      projectId: project.id,
      userId: "deleted-user",
      name: null,
      imageUrl: null,
      deleted: true,
    });
    let identityQueries = 0;
    const countingDb = new Proxy(test.db, {
      get(target, prop) {
        if (prop === "all") {
          identityQueries += 1;
          return target.all.bind(target);
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as typeof test.db;

    const resolved = await resolveTaskAssignees(countingDb, [
      { projectId: project.id, assigneeId: owner.id },
      { projectId: project.id, assigneeId: editor.id },
      { projectId: project.id, assigneeId: "deleted-user" },
    ]);

    expect(identityQueries).toBe(1);
    expect(resolved.get(`${project.id}\u0000${owner.id}`)?.status).toBe("active");
    expect(resolved.get(`${project.id}\u0000${editor.id}`)?.status).toBe("active");
    expect(resolved.get(`${project.id}\u0000deleted-user`)?.status).toBe("deleted");
  });
});
