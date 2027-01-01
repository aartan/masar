import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { boards, projectMemberships, tasks } from "@/db/schema";
import { getClient, getDb } from "@/db";
import { getLocalUser, LOCAL_USER_ID } from "@/lib/server/desktop";
import { createBoard } from "@/lib/server/boards";
import { createColumn } from "@/lib/server/columns";
import { createComment, listComments, updateComment } from "@/lib/server/comments";
import {
  cachedMembers,
  forgetMember,
  forgetProject,
  workspaceRole,
} from "@/lib/server/collaboration";
import { createProject } from "@/lib/server/projects";
import { createTask, updateTask } from "@/lib/server/tasks";
import { applyRemoteChanges } from "@/sync/apply";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const ME = "premium-user-123";

let test: TestDatabase;
let backupDir: string;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
  backupDir = mkdtempSync(join(tmpdir(), "masar-removed-"));
});

afterAll(async () => {
  await test.close();
  rmSync(backupDir, { recursive: true, force: true });
});

afterEach(async () => {
  delete process.env.MASAR_SYNC_USER_ID;
  delete process.env.MASAR_SYNC_USER_NAME;
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_API_URL;
  delete process.env.MASAR_SYNC_TOKEN;
  delete process.env.MASAR_BACKUP_DIR;
});

beforeEach(async () => {
  await test.db.delete(boards);
  await test.db.delete(projectMemberships);
  const client = getClient();
  await client.execute("delete from projects");
  await client.execute("delete from comments");
  await client.execute("delete from sync_changes");
  await client.execute("delete from sync_entity_revisions");
  await client.execute("delete from project_invites");
  rmSync(join(backupDir, "removed-projects"), { recursive: true, force: true });
  await client.execute(
    `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
     values (1, 'test-device', null, 0, null, 0, 0)
     on conflict(id) do update set
       device_id = excluded.device_id, remote_user_id = excluded.remote_user_id,
       last_revision = 0, last_synced_at = null, bootstrapped = 0, applying = 0`,
  );
});

async function seedTask() {
  const project = await createProject({ name: "Gated" }, LOCAL_USER_ID, test.db);
  const board = await createBoard({ name: "Board", projectId: project.id }, LOCAL_USER_ID, test.db);
  const column = await createColumn(board.id, { name: "To do" }, LOCAL_USER_ID, test.db);
  const task = await createTask(
    board.id,
    { columnId: column.id, title: "Track me" },
    LOCAL_USER_ID,
    test.db,
  );
  return { project, board, column, task };
}

async function seedMembership(projectId: string, role: string) {
  await test.db.insert(projectMemberships).values({
    projectId,
    userId: ME,
    role,
    name: "Ada Lovelace",
    email: "ada@example.test",
  });
}

describe("shared-project role gating", () => {
  it("blocks viewer mutations but allows comments", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    process.env.MASAR_SYNC_USER_NAME = "Ada Lovelace";
    const { project, board, column, task } = await seedTask();
    await seedMembership(project.id, "viewer");

    await expect(
      createTask(board.id, { columnId: column.id, title: "Nope" }, LOCAL_USER_ID, test.db),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      updateTask(task.id, { title: "Nope" }, LOCAL_USER_ID, test.db),
    ).rejects.toMatchObject({ status: 403 });

    // Viewers may comment; the author checks are separate.
    const comment = await createComment(
      { taskId: task.id },
      { body: "Viewer voice" },
      LOCAL_USER_ID,
      test.db,
    );
    expect(comment.body).toBe("Viewer voice");
    expect(await listComments(task.id, LOCAL_USER_ID, test.db)).toHaveLength(1);
  });

  it("allows editor mutations", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project, board, column } = await seedTask();
    await seedMembership(project.id, "editor");

    const created = await createTask(
      board.id,
      { columnId: column.id, title: "Fine" },
      LOCAL_USER_ID,
      test.db,
    );
    expect(created.title).toBe("Fine");
  });

  it("treats uncached projects as unshared", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { board, column } = await seedTask();
    // No membership cache rows: behaviour is exactly the single-user flow.
    const created = await createTask(
      board.id,
      { columnId: column.id, title: "Local" },
      LOCAL_USER_ID,
      test.db,
    );
    expect(created.title).toBe("Local");
  });

  it("reads roles and forgets projects through the cache", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedTask();
    await seedMembership(project.id, "editor");

    expect(await workspaceRole(test.db, project.id)).toBe("editor");
    const members = await cachedMembers(test.db, project.id);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ role: "editor", name: "Ada Lovelace" });

    await forgetProject(test.db, project.id);
    expect(await workspaceRole(test.db, project.id)).toBeNull();
  });

  it("drops a single member's cached row after a removal", async () => {
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedTask();
    await seedMembership(project.id, "editor");
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: "other-user",
      role: "viewer",
      name: "Other User",
      email: "other@example.test",
    });

    await forgetMember(test.db, project.id, "other-user");

    // My row survives; only the removed member vanished — no premium refetch.
    expect(await workspaceRole(test.db, project.id)).toBe("editor");
    expect(await cachedMembers(test.db, project.id)).toHaveLength(1);
  });
});

describe("revocation retention export", () => {
  it("exports pending edits and purges the project when access is revoked", async () => {
    process.env.MASAR_BACKUP_DIR = backupDir;
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project, board, column, task } = await seedTask();
    await seedMembership(project.id, "editor");
    const comment = await createComment(
      { taskId: task.id },
      { body: "Original" },
      LOCAL_USER_ID,
      test.db,
    );
    await updateComment(comment.id, { body: "Revised" }, LOCAL_USER_ID, test.db);

    // Simulate a synced mirror: no pending rows except one offline edit.
    await getClient().execute("delete from sync_changes");
    await updateTask(task.id, { title: "Offline edit" }, LOCAL_USER_ID, test.db);

    const pendingBefore = await getClient().execute(
      "select count(*) as n from sync_changes where entity_id = ?",
      [task.id],
    );
    expect(Number(pendingBefore.rows[0]?.n)).toBe(1);

    await applyRemoteChanges(100, [
      // Revocation fans out a tombstone for every entity, so the full batch
      // arrives like the server's tombstoneProjectInWorkspace produces it.
      {
        entityType: "task",
        entityId: task.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
      },
      {
        entityType: "column",
        entityId: column.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
      },
      {
        entityType: "board",
        entityId: board.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
      },
      {
        entityType: "project",
        entityId: project.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
      },
    ]);

    // The local copy is gone (project deletion cascades), the membership
    // cache is cleared and the pending outbox row was purged.
    expect((await test.db.select().from(boards).where(eq(boards.id, board.id))).length).toBe(0);
    expect((await test.db.select().from(tasks).where(eq(tasks.id, task.id))).length).toBe(0);
    expect(await workspaceRole(test.db, project.id)).toBeNull();
    expect(
      (
        await getClient().execute("select count(*) as n from sync_changes where entity_id = ?", [
          task.id,
        ])
      ).rows[0]?.n,
    ).toBe(0);

    // The export preserves the project and its offline edit.
    const removedDir = join(backupDir, "removed-projects");
    const files = readdirSync(removedDir);
    expect(files).toHaveLength(1);
    const exported = JSON.parse(readFileSync(join(removedDir, files[0]!), "utf8")) as {
      format: string;
      workspace: {
        projects: Array<{ id: string }>;
        tasks: Array<{ title: string }>;
        comments: Array<{ id: string; edited: number }>;
      };
    };
    expect(exported.format).toBe("masar-backup");
    expect(exported.workspace.projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: project.id })]),
    );
    expect(exported.workspace.tasks).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "Offline edit" })]),
    );
    expect(exported.workspace.comments).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: comment.id, edited: 1 })]),
    );
  });

  it("leaves ordinary single-user project deletions untouched", async () => {
    process.env.MASAR_BACKUP_DIR = backupDir;
    const { project, board } = await seedTask();
    // No membership cache: a normal project tombstone keeps the plain flow,
    // which re-parents surviving boards into the default project.
    await getClient().execute("delete from sync_changes");

    await applyRemoteChanges(200, [
      {
        entityType: "project",
        entityId: project.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 200,
      },
    ]);

    const removedDir = join(backupDir, "removed-projects");
    if (existsSync(removedDir)) {
      expect(readdirSync(removedDir)).toHaveLength(0);
    }
    const [survivingBoard] = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(survivingBoard).toBeDefined();
    expect(survivingBoard!.projectId).not.toBe(project.id);
  });
});
