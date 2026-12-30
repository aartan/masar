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
import { workspaceRole } from "@/lib/server/collaboration";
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
  delete process.env.MASAR_SYNC_SCOPE;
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
  await client.execute("delete from workspace_meta");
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

function projectTombstone(projectId: string, sourceWorkspaceId: string | null) {
  return {
    entityType: "project" as const,
    entityId: projectId,
    deleted: true,
    data: {},
    updatedAt: new Date().toISOString(),
    revision: 100,
    sourceWorkspaceId,
  };
}

describe("revocation detection in the tombstone path", () => {
  it("exports and reports a foreign replica tombstone even without a cached membership", async () => {
    process.env.MASAR_BACKUP_DIR = backupDir;
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project, board, column, task } = await seedTask();

    // Simulate a mirror whose membership cache was never populated (e.g. a
    // restored backup): no membership rows, one unsynchronised offline edit.
    await getClient().execute("delete from sync_changes");
    await updateTask(task.id, { title: "Offline edit" }, LOCAL_USER_ID, test.db);
    expect(
      Number(
        (
          await getClient().execute("select count(*) as n from sync_changes where entity_id = ?", [
            task.id,
          ])
        ).rows[0]?.n,
      ),
    ).toBe(1);

    const result = await applyRemoteChanges(100, [
      // The server's revocation fan-out tombstones every entity with the
      // owner's workspace provenance; replicated rows are never null.
      { ...projectTombstone(project.id, "foreign-owner-workspace") },
      {
        entityType: "board" as const,
        entityId: board.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
        sourceWorkspaceId: "foreign-owner-workspace",
      },
      {
        entityType: "column" as const,
        entityId: column.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
        sourceWorkspaceId: "foreign-owner-workspace",
      },
      {
        entityType: "task" as const,
        entityId: task.id,
        deleted: true,
        data: {},
        updatedAt: new Date().toISOString(),
        revision: 100,
        sourceWorkspaceId: "foreign-owner-workspace",
      },
    ]);

    // The gate must learn about the revocation, not just the cached case.
    expect(result.revokedProjectIds).toEqual([project.id]);

    // The local copy is gone and the pending edit was preserved in the export.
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
    expect(
      (
        await getClient().execute("select value from workspace_meta where key = ?", [
          `removed_project_export:${project.id}`,
        ])
      ).rows.length,
    ).toBe(1);

    const removedDir = join(backupDir, "removed-projects");
    const files = readdirSync(removedDir);
    expect(files).toHaveLength(1);
    const exported = JSON.parse(readFileSync(join(removedDir, files[0]!), "utf8")) as {
      workspace: { projects: Array<{ id: string }>; tasks: Array<{ title: string }> };
    };
    expect(exported.workspace.projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: project.id })]),
    );
    expect(exported.workspace.tasks).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "Offline edit" })]),
    );
  });

  it("reports cached revocations through the same gate", async () => {
    process.env.MASAR_BACKUP_DIR = backupDir;
    process.env.MASAR_SYNC_USER_ID = ME;
    const { project } = await seedTask();
    await test.db.insert(projectMemberships).values({
      projectId: project.id,
      userId: ME,
      role: "editor",
      name: "Ada Lovelace",
      email: "ada@example.test",
    });

    const result = await applyRemoteChanges(100, [projectTombstone(project.id, null)]);

    expect(result.revokedProjectIds).toEqual([project.id]);
  });

  it("keeps own-project tombstones on the legacy re-parenting flow", async () => {
    process.env.MASAR_BACKUP_DIR = backupDir;
    const { project, board } = await seedTask();
    await getClient().execute("delete from sync_changes");

    const result = await applyRemoteChanges(200, [projectTombstone(project.id, null)]);

    // No membership cache and no foreign provenance: this is the user's own
    // cross-device deletion. No export, no revocation, boards re-parent.
    expect(result.revokedProjectIds).toEqual([]);
    const removedDir = join(backupDir, "removed-projects");
    if (existsSync(removedDir)) {
      expect(readdirSync(removedDir)).toHaveLength(0);
    }
    const [survivingBoard] = await test.db.select().from(boards).where(eq(boards.id, board.id));
    expect(survivingBoard).toBeDefined();
    expect(survivingBoard!.projectId).not.toBe(project.id);
  });
});
