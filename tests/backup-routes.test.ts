import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createLocalApp } from "@/server/app";
import { getDb } from "@/db";
import { parseBackup, summarizeBackup } from "@/backup/format";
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
  delete process.env.MASAR_SYNC_SCOPE;
  delete process.env.MASAR_MAX_BACKUP_BYTES;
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

    const response = await request("/api/backup/restore", {
      method: "POST",
      body: JSON.stringify({
        backup: makeBackup(),
        revisions: {
          workspaceRevision: 12,
          entities: [
            { entityType: "project", entityId: "project-1", revision: 6 },
            { entityType: "task", entityId: "task-1", revision: 11 },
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
    ]);
    const state = await test.client.execute(
      "select last_revision, applying from sync_state where id = 1",
    );
    expect(state.rows[0]).toMatchObject({ last_revision: 12, applying: 0 });
  });
});
