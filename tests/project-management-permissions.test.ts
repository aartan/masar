import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { boards, projectMemberships } from "@/db/schema";
import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment } from "@/lib/server/comments";
import {
  archiveProject,
  createProject,
  deleteProject,
  restoreProject,
  updateProject,
} from "@/lib/server/projects";
import { createTask } from "@/lib/server/tasks";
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
  await test.client.execute("delete from project_memberships");
  await test.client.execute("delete from comments");
});

/**
 * Shared-project role matrix: project management (rename, archive, delete)
 * is owner-only per the premium API's authoritative contract; editors may
 * create and edit content but not manage the project; viewers may view and
 * comment only. The local API mirrors those rules so a non-owner can never
 * corrupt local state before the premium push is rejected.
 */
async function seedShared(role: "owner" | "editor" | "viewer") {
  process.env.MASAR_SYNC_USER_ID = ME;
  process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
  const project = await createProject({ name: `Matrix ${role}` }, owner.id, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, owner.id, test.db);
  const column = await createColumn(board.id, { name: "To do" }, owner.id, test.db);
  const task = await createTask(
    board.id,
    { columnId: column.id, title: "Task" },
    owner.id,
    test.db,
  );
  await test.db.insert(projectMemberships).values({
    projectId: project.id,
    userId: ME,
    role,
    name: "Ada Lovelace",
    email: "ada@example.com",
    joinedAt: new Date(),
  });
  return { project, board, task };
}

describe("project management permission matrix", () => {
  for (const role of ["viewer", "editor"] as const) {
    it(`a ${role} cannot rename, archive, restore or delete the project`, async () => {
      const { project, task } = await seedShared(role);

      await expect(
        updateProject(project.id, { name: "Renamed" }, owner.id, test.db),
      ).rejects.toMatchObject({ status: 403 });
      await expect(archiveProject(project.id, owner.id, test.db)).rejects.toMatchObject({
        status: 403,
      });
      await expect(restoreProject(project.id, owner.id, test.db)).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        deleteProject(project.id, owner.id, project.name, test.db),
      ).rejects.toMatchObject({ status: 403 });

      // Content is untouched.
      const [row] = await test.db.select().from(boards).where(eq(boards.projectId, project.id));
      expect(row).toBeDefined();
      await expect(
        createComment({ taskId: task.id }, { body: "Still here" }, owner.id, test.db),
      ).resolves.toBeTruthy();
    });

    it(`a ${role} can create spaces`, async () => {
      const { project } = await seedShared(role);
      if (role === "viewer") {
        await expect(
          createBoard({ name: "Blocked", projectId: project.id }, owner.id, test.db),
        ).rejects.toMatchObject({ status: 403 });
      } else {
        await expect(
          createBoard({ name: "Allowed", projectId: project.id }, owner.id, test.db),
        ).resolves.toBeTruthy();
      }
    });

    it(`a ${role} can comment`, async () => {
      const { task } = await seedShared(role);
      await expect(
        createComment({ taskId: task.id }, { body: "Viewer voice" }, owner.id, test.db),
      ).resolves.toBeTruthy();
    });
  }

  it("an owner member may rename, archive, restore and delete the project", async () => {
    const { project } = await seedShared("owner");

    await expect(
      updateProject(project.id, { name: "Renamed" }, owner.id, test.db),
    ).resolves.toMatchObject({ name: "Renamed" });
    await expect(archiveProject(project.id, owner.id, test.db)).resolves.toMatchObject({
      archived: true,
    });
    await expect(restoreProject(project.id, owner.id, test.db)).resolves.toMatchObject({
      archived: false,
    });
    await archiveProject(project.id, owner.id, test.db);
    await expect(deleteProject(project.id, owner.id, "Renamed", test.db)).resolves.toBeUndefined();
  });

  it("an unshared local project keeps full management (no membership rows)", async () => {
    const project = await createProject({ name: "Local" }, owner.id, test.db);
    await expect(
      updateProject(project.id, { name: "Local renamed" }, owner.id, test.db),
    ).resolves.toMatchObject({ name: "Local renamed" });
    await expect(archiveProject(project.id, owner.id, test.db)).resolves.toMatchObject({
      archived: true,
    });
    await expect(
      deleteProject(project.id, owner.id, "Local renamed", test.db),
    ).resolves.toBeUndefined();
  });
});
