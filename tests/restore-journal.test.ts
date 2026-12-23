import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createFileRestoreJournalStore,
  restoreJournalPath,
} from "../desktop/src/premium/restore-journal";
import type { RestoreJournal } from "../desktop/src/premium/restore";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "masar-journal-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function journal(overrides: Partial<RestoreJournal> = {}): RestoreJournal {
  return {
    version: 1,
    id: "idempotency-key-1",
    userId: "user-1",
    purpose: "restore",
    phase: "cloud-pending",
    backup: { format: "masar-backup", version: 1, workspace: {} },
    cloud: null,
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
  };
}

describe("file restore journal store", () => {
  it("round-trips a cloud-restored journal through the file", async () => {
    const store = createFileRestoreJournalStore(directory);
    const value = journal({
      phase: "cloud-restored",
      cloud: {
        workspaceRevision: 5,
        entities: [{ entityType: "project", entityId: "p1", revision: 4 }],
        snapshotId: "snap-1",
      },
    });
    await store.save(value);
    expect(await store.load()).toEqual(value);
  });

  it("creates the directory on demand and clears the file", async () => {
    const nested = join(directory, "nested", "deeper");
    const store = createFileRestoreJournalStore(nested);
    expect(await store.load()).toBeNull();
    await store.save(journal());
    expect((await store.load())?.id).toBe("idempotency-key-1");
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it("returns null for malformed JSON instead of throwing", async () => {
    writeFileSync(restoreJournalPath(directory), "not json at all");
    const store = createFileRestoreJournalStore(directory);
    expect(await store.load()).toBeNull();
  });

  it.each([
    ["a wrong version", journal({ version: 2 as 1 })],
    ["a missing id", journal({ id: "" })],
    ["an unknown phase", journal({ phase: "half-done" as "cloud-pending" })],
    ["a non-string user", { ...journal(), userId: 7 }],
  ])("rejects %s", async (_label, value) => {
    const store = createFileRestoreJournalStore(directory);
    await store.save(value as RestoreJournal);
    expect(await store.load()).toBeNull();
  });

  it("treats journals written before the purpose split as restores", async () => {
    const legacy = journal() as unknown as Record<string, unknown>;
    delete legacy.purpose;
    writeFileSync(restoreJournalPath(directory), JSON.stringify(legacy));
    const store = createFileRestoreJournalStore(directory);
    expect(await store.load()).toMatchObject({ purpose: "restore", phase: "cloud-pending" });
  });

  it("keeps a recovery-purpose journal intact across saves", async () => {
    const store = createFileRestoreJournalStore(directory);
    await store.save(
      journal({
        purpose: "recovery",
        phase: "cloud-restored",
        cloud: { workspaceRevision: 9, entities: [] },
      }),
    );
    expect(await store.load()).toMatchObject({ purpose: "recovery", phase: "cloud-restored" });
  });

  it("writes atomically without leaving temporary files behind", async () => {
    const store = createFileRestoreJournalStore(directory);
    await store.save(journal());
    await store.save(
      journal({ phase: "cloud-restored", cloud: { workspaceRevision: 2, entities: [] } }),
    );
    const entries = readdirSync(directory);
    expect(entries).toEqual(["restore-journal.json"]);
    const onDisk = JSON.parse(
      readFileSync(restoreJournalPath(directory), "utf8"),
    ) as RestoreJournal;
    expect(onDisk.phase).toBe("cloud-restored");
  });
});
