import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getClient } from "@/db";
import { labels, projectMemberships } from "@/db/schema";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { createBoard, getBoardDetail } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createLabel, deleteLabel, listGlobalLabels, updateLabel } from "@/lib/server/labels";
import { createProject } from "@/lib/server/projects";
import { createTask, getTaskDetail, updateTask } from "@/lib/server/tasks";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const ME = "premium-user-labels";
const OTHER = "premium-owner-labels";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  await getLocalUser();
});

afterAll(async () => {
  await test.close();
});

afterEach(() => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
});

beforeEach(async () => {
  const client = getClient();
  await test.db.delete(projectMemberships);
  await test.db.delete(labels);
  await client.execute("delete from task_labels");
  await client.execute("delete from tasks");
  await client.execute("delete from columns");
  await client.execute("delete from boards");
  await client.execute("delete from projects");
  await client.execute("delete from sync_changes");
  await client.execute("delete from sync_entity_revisions");
});

async function seedProjectWithBoard(name = "Shared") {
  const project = await createProject({ name }, LOCAL_USER_ID, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, LOCAL_USER_ID, test.db);
  const column = await createColumn(board.id, { name: "To do" }, LOCAL_USER_ID, test.db);
  return { project, board, column };
}

async function seedMember(projectId: string, userId: string, role: string) {
  await test.db.insert(projectMemberships).values({
    projectId,
    userId,
    role,
    name: "Member",
    email: `${userId}@example.test`,
  });
}

async function shareWith(projectId: string, role: string) {
  process.env.MASAR_SYNC_USER_ID = ME;
  process.env.MASAR_SYNC_USER_NAME = "Member";
  await seedMember(projectId, OTHER, "owner");
  await seedMember(projectId, ME, role);
}

describe("shared project labels", () => {
  it("shows only project labels in a shared project and excludes personal globals", async () => {
    const { project, board } = await seedProjectWithBoard();
    await createLabel(LOCAL_USER_ID, { name: "Personal", scope: "global" }, test.db);
    await createLabel(
      LOCAL_USER_ID,
      { name: "Shared", scope: "project", projectId: project.id },
      test.db,
    );
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Owner";
    await seedMember(project.id, ME, "owner");
    await seedMember(project.id, OTHER, "editor");

    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    expect(detail.labels.map((label) => label.name)).toEqual(["Shared"]);
  });

  it("does not let a collaborator attach their global label to a shared task", async () => {
    const { project, board, column } = await seedProjectWithBoard();
    const personal = await createLabel(
      LOCAL_USER_ID,
      { name: "Personal", scope: "global" },
      test.db,
    );
    await shareWith(project.id, "editor");

    await expect(
      createTask(
        board.id,
        { columnId: column.id, title: "Task", labelIds: [personal.id] },
        LOCAL_USER_ID,
        test.db,
      ),
    ).rejects.toThrow("not available in this space");
  });

  it("allows an editor to create, update, and delete project labels", async () => {
    const { project, board } = await seedProjectWithBoard();
    await shareWith(project.id, "editor");

    const created = await createLabel(
      LOCAL_USER_ID,
      { name: "Triage", color: "amber", scope: "project", projectId: project.id },
      test.db,
    );
    expect(created).toMatchObject({ name: "Triage", projectId: project.id });

    const updated = await updateLabel(created.id, { name: "Reviewed" }, LOCAL_USER_ID, test.db);
    expect(updated.name).toBe("Reviewed");

    await deleteLabel(created.id, LOCAL_USER_ID, test.db);
    expect((await getBoardDetail(board.id, LOCAL_USER_ID, test.db)).labels).toEqual([]);
  });

  it("lets a viewer see project labels but rejects every label mutation", async () => {
    const { project, board, column } = await seedProjectWithBoard();
    const existing = await createLabel(
      LOCAL_USER_ID,
      { name: "Shared", scope: "project", projectId: project.id },
      test.db,
    );
    const task = await createTask(
      board.id,
      { columnId: column.id, title: "Task" },
      LOCAL_USER_ID,
      test.db,
    );
    await shareWith(project.id, "viewer");

    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    expect(detail.labels.map((label) => label.name)).toEqual(["Shared"]);

    await expect(
      createLabel(
        LOCAL_USER_ID,
        { name: "Nope", scope: "project", projectId: project.id },
        test.db,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      updateLabel(existing.id, { name: "Changed" }, LOCAL_USER_ID, test.db),
    ).rejects.toMatchObject({ status: 403 });
    await expect(deleteLabel(existing.id, LOCAL_USER_ID, test.db)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      updateTask(task.id, { labelIds: [existing.id] }, LOCAL_USER_ID, test.db),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("deleting a project label leaves the identically named global label intact", async () => {
    const { project } = await seedProjectWithBoard();
    const global = await createLabel(LOCAL_USER_ID, { name: "Bug", scope: "global" }, test.db);
    const projectLabel = await createLabel(
      LOCAL_USER_ID,
      { name: "Bug", color: "rose", scope: "project", projectId: project.id },
      test.db,
    );
    await shareWith(project.id, "editor");

    await deleteLabel(projectLabel.id, LOCAL_USER_ID, test.db);

    const globals = await listGlobalLabels(LOCAL_USER_ID, test.db);
    expect(globals).toHaveLength(1);
    expect(globals[0]).toMatchObject({ id: global.id, name: "Bug", projectId: null });
  });

  it("keeps project labels and task assignments valid after the project becomes private", async () => {
    const { project, board, column } = await seedProjectWithBoard();
    const projectLabel = await createLabel(
      LOCAL_USER_ID,
      { name: "Shared", scope: "project", projectId: project.id },
      test.db,
    );
    await shareWith(project.id, "editor");
    const task = await createTask(
      board.id,
      { columnId: column.id, title: "Task", labelIds: [projectLabel.id] },
      LOCAL_USER_ID,
      test.db,
    );

    // The last collaborator is removed; no non-owner membership remains.
    await test.db.delete(projectMemberships);
    delete process.env.MASAR_SYNC_USER_ID;

    const detail = await getBoardDetail(board.id, LOCAL_USER_ID, test.db);
    expect(detail.labels.map((label) => label.id)).toEqual([projectLabel.id]);
    expect((await getTaskDetail(task.id, LOCAL_USER_ID, test.db)).labelIds).toEqual([
      projectLabel.id,
    ]);
    const updated = await updateLabel(
      projectLabel.id,
      { name: "Still mine" },
      LOCAL_USER_ID,
      test.db,
    );
    expect(updated.name).toBe("Still mine");
  });
});
