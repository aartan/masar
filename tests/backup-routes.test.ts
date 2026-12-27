import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createLocalApp } from "@/server/app";
import { getDb } from "@/db";
import { parseBackup, summarizeBackup } from "@/backup/format";
import { clearRecoveryFiles } from "@/backup/recovery";
import { getLocalUser } from "@/lib/server/desktop";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";
import { makeBackup } from "./helpers/backup-fixtures";

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  getDb();
  await getLocalUser();
  app = createLocalApp();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
});

beforeEach(async () => {
  await clearRecoveryFiles();
  await test.client.execute("delete from sync_changes");
  await test.client.execute("delete from sync_conflicts");
  await test.client.execute("delete from sync_entity_revisions");
  await test.client.execute("delete from sync_state");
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

afterEach(async () => {
  await clearRecoveryFiles();
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_MAX_BACKUP_BYTES;
  delete process.env.MASAR_MAX_BACKUP_ENTITIES;
});

async function request(path: string, init: RequestInit = {}) {
  return app.request(`http://localhost${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("backup routes", () => {
  it("exports the active workspace as a versioned backup document", async () => {
    const response = await request("/api/backup/export");
    expect(response.status).toBe(200);
    const backup = await json<unknown>(response);
    const parsed = parseBackup(backup);
    expect(parsed.format).toBe("masar-backup");
    expect(parsed.version).toBe(1);
  });

  it("restores a backup over the offline workspace and reports the summary", async () => {
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: makeBackup() }),
    });
    expect(response.status).toBe(200);
    const body = await json<{ summary: ReturnType<typeof summarizeBackup>; mode: string }>(
      response,
    );
    expect(body.mode).toBe("offline");
    expect(body.summary.projects).toBe(1);
    expect(body.summary.tasks).toBe(1);

    const rows = await test.client.execute("select id from projects");
    expect(rows.rows).toEqual([{ id: "project-1" }]);
  });

  it("rejects a malformed backup without touching the workspace", async () => {
    const bad = makeBackup();
    bad.workspace.tasks[0]!.board_id = "missing-board";
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: bad }),
    });
    expect(response.status).toBe(422);
    const rows = await test.client.execute("select count(*) as count from projects");
    expect(Number(rows.rows[0]?.count ?? 0)).toBe(0);
  });

  it("rejects a body that is not valid JSON", async () => {
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: "not json",
    });
    expect(response.status).toBe(400);
  });

  it("rejects an oversized backup body", async () => {
    process.env.MASAR_MAX_BACKUP_BYTES = "1024";
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: makeBackup() }),
    });
    expect(response.status).toBe(413);
  });

  it("requires server-assigned revisions when the workspace is a sync mirror", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: makeBackup() }),
    });
    expect(response.status).toBe(409);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("connected to premium sync"),
    });
  });

  it("restores a sync mirror with revisions and seeds the entity revision table", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    await test.client.execute(
      "insert into sync_state (id, device_id, remote_user_id, last_revision, bootstrapped, applying) values (1, 'dev-1', 'remote-user-a', 5, 1, 0)",
    );
    // Cloud sync stores images in R2, so an online backup references them by
    // canonical URL instead of embedding data URLs.
    const onlineBackup = makeBackup();
    onlineBackup.workspace.task_images[0]!.url = "/api/images/image-1";

    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({
        backup: onlineBackup,
        revisions: {
          workspaceRevision: 12,
          entities: [
            { entityType: "project", entityId: "project-1", revision: 6 },
            { entityType: "task", entityId: "task-1", revision: 11 },
            { entityType: "task_dependency", entityId: "task-2:task-1", revision: 12 },
          ],
        },
      }),
    });
    expect(response.status).toBe(200);
    const body = await json<{ mode: string }>(response);
    expect(body.mode).toBe("online");

    const revisions = await test.client.execute(
      "select entity_type, entity_id, revision from sync_entity_revisions order by revision",
    );
    expect(revisions.rows).toEqual([
      { entity_type: "project", entity_id: "project-1", revision: 6 },
      { entity_type: "task", entity_id: "task-1", revision: 11 },
      { entity_type: "task_dependency", entity_id: "task-2:task-1", revision: 12 },
    ]);
    const state = await test.client.execute(
      "select last_revision, applying from sync_state where id = 1",
    );
    expect(state.rows[0]).toMatchObject({ last_revision: 12, applying: 0 });
  });

  it("saves an automatic recovery snapshot and can restore the previous workspace", async () => {
    const original = makeBackup();
    original.workspace.projects[0]!.name = "Original";
    const first = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: original }),
    });
    expect(first.status).toBe(200);

    const incoming = makeBackup();
    incoming.workspace.projects[0]!.name = "Incoming";
    const second = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: incoming }),
    });
    expect(second.status).toBe(200);
    const restoredBody = await json<{
      recovery: { snapshotId: string; createdAt: string };
    }>(second);
    expect(restoredBody.recovery.snapshotId).toBeTruthy();
    expect(
      (await test.client.execute("select name from projects where id = 'project-1'")).rows[0],
    ).toEqual({ name: "Incoming" });

    const infoResponse = await request("/api/backup/recovery");
    expect(infoResponse.status).toBe(200);
    const info = await json<{
      available: boolean;
      snapshot: { id: string; summary: { projects: number } };
    }>(infoResponse);
    expect(info.available).toBe(true);
    expect(info.snapshot.id).toBe(restoredBody.recovery.snapshotId);
    expect(info.snapshot.summary.projects).toBe(1);

    const recoverResponse = await request("/api/backup/recover", { method: "POST" });
    expect(recoverResponse.status).toBe(200);
    const recovered = await json<{ recoveredFrom: { snapshotId: string } }>(recoverResponse);
    expect(recovered.recoveredFrom.snapshotId).toBe(restoredBody.recovery.snapshotId);
    expect(
      (await test.client.execute("select name from projects where id = 'project-1'")).rows[0],
    ).toEqual({ name: "Original" });
  });

  it("rejects embedded free-workspace images for an online restore before changing data", async () => {
    process.env.MASAR_SYNC_SCOPE = "remote-user-a";
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({
        backup: makeBackup(),
        revisions: { workspaceRevision: 1, entities: [] },
      }),
    });
    expect(response.status).toBe(422);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("embedded images"),
    });
    const rows = await test.client.execute("select count(*) as count from projects");
    expect(Number(rows.rows[0]?.count ?? 0)).toBe(0);
    const info = await json<{ available: boolean }>(await request("/api/backup/recovery"));
    expect(info.available).toBe(false);
  });

  it("rejects a backup that exceeds the configured entity limit", async () => {
    process.env.MASAR_MAX_BACKUP_ENTITIES = "2";
    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({ backup: makeBackup() }),
    });
    expect(response.status).toBe(422);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("too many items"),
    });
  });
});
