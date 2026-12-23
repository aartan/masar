import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { parseBackup } from "@/backup/format";
import { getDb } from "@/db";
import {
  clearRecoveryFiles,
  getRecoveryInfo,
  reconcilePendingSnapshots,
  RecoverySnapshotError,
  RecoveryUnavailableError,
  restorePreviousWorkspace,
  restoreWorkspaceWithRecovery,
  stageRecoverySnapshot,
} from "@/backup/recovery";
import { readSyncData, restoreWorkspaceAtomic, RestoreVerificationError } from "@/backup/restore";
import { getLocalUser } from "@/lib/server/desktop";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";
import { makeBackup } from "./helpers/backup-fixtures";

let test: TestDatabase;
let backupDir: string;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  backupDir = mkdtempSync(join(tmpdir(), "masar-recovery-"));
  process.env.MASAR_BACKUP_DIR = backupDir;
  getDb();
  await getLocalUser();
});

afterAll(async () => {
  await test.close();
  rmSync(backupDir, { recursive: true, force: true });
  delete process.env.DATABASE_URL;
  delete process.env.MASAR_BACKUP_DIR;
});

beforeEach(async () => {
  for (const table of [
    "sync_changes",
    "sync_conflicts",
    "sync_entity_revisions",
    "sync_state",
    "task_labels",
    "comments",
    "subtasks",
    "task_images",
    "tasks",
    "labels",
    "columns",
    "notes",
    "whiteboards",
    "boards",
    "folders",
    "projects",
  ]) {
    await test.client.execute(`delete from ${table}`);
  }
  await clearRecoveryFiles();
});

afterEach(async () => {
  await clearRecoveryFiles();
  delete process.env.MASAR_SYNC_SCOPE;
});

async function projectNames(): Promise<string[]> {
  const rows = await test.client.execute("select name from projects order by rowid");
  return rows.rows.map((row) => String(row.name));
}

async function seedSyncData(): Promise<void> {
  await test.client.execute(
    `insert into sync_state (id, device_id, remote_user_id, last_revision, last_synced_at, bootstrapped, applying)
     values (1, 'dev-1', 'user-1', 7, 1000, 1, 0)`,
  );
  await test.client.execute(
    `insert into sync_changes (id, entity_type, entity_id, deleted, data, updated_at, base_revision, created_at)
     values (1, 'project', 'project-pending', 0, '{"name":"Pending"}', 1500, 6, 1500)`,
  );
  await test.client.execute(
    `insert into sync_entity_revisions (entity_type, entity_id, revision) values ('project', 'project-1', 5)`,
  );
  await test.client.execute(
    `insert into sync_conflicts
       (id, entity_type, entity_id, local_data, local_deleted, local_updated_at,
        cloud_data, cloud_deleted, cloud_updated_at, winning_revision,
        project_id, project_name, board_id, board_name, entity_label, created_at)
     values ('c-1', 'project', 'project-1', '{}', 0, 1200, '{}', 0, 1300, 4,
             'project-1', 'Project', null, null, 'Project', 1300)`,
  );
}

describe("automatic recovery snapshots", () => {
  it("stages, verifies and promotes a snapshot on a successful restore", async () => {
    const backup = makeBackup();
    backup.workspace.projects[0]!.name = "Restored A";
    const result = await restoreWorkspaceWithRecovery(parseBackup(backup));

    expect(await projectNames()).toEqual(["Restored A"]);

    const info = await getRecoveryInfo();
    expect(info.available).toBe(true);
    expect(info.source).toBe("latest");
    expect(info.snapshot?.id).toBe(result.snapshot.id);
    // The snapshot captured the pre-restore (empty) workspace.
    expect(info.snapshot?.summary.projects).toBe(0);
  });

  it("captures sync bookkeeping in the snapshot and restores it on recovery", async () => {
    await seedSyncData();
    const before = await readSyncData(test.client);

    const backup = makeBackup();
    backup.workspace.projects[0]!.name = "Restored A";
    await restoreWorkspaceWithRecovery(parseBackup(backup));
    expect(await projectNames()).toEqual(["Restored A"]);
    // The restore cleared the outbox and cursor.
    const afterRestore = await readSyncData(test.client);
    expect(afterRestore.state).toBeNull();

    const recovered = await restorePreviousWorkspace();
    expect(recovered.summary.projects).toBe(0);
    expect(await projectNames()).toEqual([]);
    // The exact sync bookkeeping from before the restore is back.
    expect(await readSyncData(test.client)).toEqual(before);

    // The recovery itself staged the state it undid as the next snapshot.
    const info = await getRecoveryInfo();
    expect(info.available).toBe(true);
    expect(info.snapshot?.id).toBe(recovered.snapshot.id);
    expect(info.snapshot?.summary.projects).toBe(1);
  });

  it("rolls back automatically when post-commit verification fails and keeps the previous snapshot", async () => {
    const first = makeBackup();
    first.workspace.projects[0]!.name = "Restored A";
    const firstResult = await restoreWorkspaceWithRecovery(parseBackup(first));
    const retainedId = firstResult.snapshot.id;

    const second = makeBackup();
    second.workspace.projects[0]!.name = "Restored B";
    const failure = restoreWorkspaceWithRecovery(parseBackup(second), {
      hooks: {
        verifyPostCommit: async () => {
          throw new Error("verification boom");
        },
      },
    });
    await expect(failure).rejects.toBeInstanceOf(RestoreVerificationError);
    await expect(failure).rejects.toThrow(/rolled back/);

    expect(await projectNames()).toEqual(["Restored A"]);
    const info = await getRecoveryInfo();
    expect(info.available).toBe(true);
    expect(info.snapshot?.id).toBe(retainedId);
  });

  it("leaves the workspace and previous snapshot intact when the restore transaction fails", async () => {
    const first = makeBackup();
    first.workspace.projects[0]!.name = "Restored A";
    const firstResult = await restoreWorkspaceWithRecovery(parseBackup(first));

    const second = makeBackup();
    second.workspace.projects[0]!.name = "Restored B";
    await expect(
      restoreWorkspaceWithRecovery(parseBackup(second), {
        hooks: {
          beforeCommit: async () => {
            throw new Error("transaction boom");
          },
        },
      }),
    ).rejects.toThrow("transaction boom");

    expect(await projectNames()).toEqual(["Restored A"]);
    const info = await getRecoveryInfo();
    expect(info.snapshot?.id).toBe(firstResult.snapshot.id);
  });

  it("reconciles a pending snapshot after an interrupted restore", async () => {
    const backup = makeBackup();
    backup.workspace.projects[0]!.name = "Interrupted";
    const staged = await stageRecoverySnapshot(test.client, parseBackup(backup), "before-restore");
    // The restore committed but the process "died" before promotion.
    await restoreWorkspaceAtomic(parseBackup(backup));

    const reconciled = await reconcilePendingSnapshots(test.client);
    expect(reconciled).toBe(true);
    expect(await projectNames()).toEqual(["Interrupted"]);

    const info = await getRecoveryInfo();
    expect(info.available).toBe(true);
    expect(info.source).toBe("latest");
    expect(info.snapshot?.id).toBe(staged.snapshot.id);
  });

  it("leaves unrelated pending snapshots alone when no restore committed", async () => {
    const backup = makeBackup();
    const staged = await stageRecoverySnapshot(test.client, parseBackup(backup), "before-restore");
    // The transaction never committed: the workspace still does not match the
    // pending snapshot's target fingerprint.
    const reconciled = await reconcilePendingSnapshots(test.client);
    expect(reconciled).toBe(false);
    // The pending snapshot remains readable as a fallback recovery source.
    const info = await getRecoveryInfo();
    expect(info.available).toBe(true);
    expect(info.source).toBe("pending");
    expect(info.snapshot?.id).toBe(staged.snapshot.id);
  });

  it("reports no recovery snapshot when nothing was ever restored", async () => {
    const info = await getRecoveryInfo();
    expect(info.available).toBe(false);
    expect(info.snapshot).toBeNull();
    await expect(restorePreviousWorkspace()).rejects.toBeInstanceOf(RecoveryUnavailableError);
  });

  it("rejects a snapshot that belongs to another workspace scope", async () => {
    process.env.MASAR_SYNC_SCOPE = "scope-other";
    const backup = makeBackup();
    const staged = await stageRecoverySnapshot(test.client, parseBackup(backup), "before-restore");
    // Promote under the foreign scope, then switch back to the local scope.
    const { promoteRecoverySnapshot } = await import("@/backup/recovery");
    await promoteRecoverySnapshot(staged.filePath, "scope-other");
    delete process.env.MASAR_SYNC_SCOPE;

    // The local scope never sees the foreign snapshot: it is simply absent.
    const info = await getRecoveryInfo();
    expect(info.available).toBe(false);
    expect(info.snapshot).toBeNull();
    await expect(restorePreviousWorkspace()).rejects.toBeInstanceOf(RecoveryUnavailableError);

    // Under its own scope the snapshot is readable again.
    process.env.MASAR_SYNC_SCOPE = "scope-other";
    const foreign = await getRecoveryInfo();
    expect(foreign.available).toBe(true);
    expect(foreign.snapshot?.id).toBe(staged.snapshot.id);
    delete process.env.MASAR_SYNC_SCOPE;
    // Remove the foreign snapshot so later tests see a clean directory.
    await clearRecoveryFiles();
    process.env.MASAR_SYNC_SCOPE = "scope-other";
    await clearRecoveryFiles();
    delete process.env.MASAR_SYNC_SCOPE;
  });

  it("treats a corrupt snapshot file as unreadable instead of crashing", async () => {
    const backup = makeBackup();
    const staged = await stageRecoverySnapshot(test.client, parseBackup(backup), "before-restore");
    const { promoteRecoverySnapshot } = await import("@/backup/recovery");
    await promoteRecoverySnapshot(staged.filePath);

    const digest = createHash("sha256").update("local").digest("hex").slice(0, 8);
    const latestPath = join(backupDir, `latest-local-${digest}.json`);
    expect(existsSync(latestPath)).toBe(true);
    writeFileSync(latestPath, "this is not json");

    const info = await getRecoveryInfo();
    expect(info.available).toBe(false);
    expect(info.error).toContain("not valid JSON");
    await expect(restorePreviousWorkspace()).rejects.toBeInstanceOf(RecoverySnapshotError);
    await clearRecoveryFiles();
  });
});
