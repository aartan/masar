import { describe, expect, it, vi } from "vitest";

import {
  LocalRestoreAfterCloudError,
  restoreCloudAndLocal,
  restoreLocalWorkspaceOnly,
  resumeOnlineRestore,
  validateCloudRestoreResult,
  withSyncPause,
  type CloudRestoreResult,
  type LocalApi,
  type RestoreJournal,
  type RestoreJournalStore,
} from "../desktop/src/premium/restore";
import { PremiumApiError } from "../desktop/src/premium/client";

function memoryJournal(initial: RestoreJournal | null = null): {
  store: RestoreJournalStore;
  saves: RestoreJournal[];
  current(): RestoreJournal | null;
} {
  let value = initial ? (structuredClone(initial) as RestoreJournal) : null;
  const saves: RestoreJournal[] = [];
  return {
    store: {
      load: async () => (value ? (structuredClone(value) as RestoreJournal) : null),
      save: async (journal) => {
        value = structuredClone(journal) as RestoreJournal;
        saves.push(structuredClone(journal) as RestoreJournal);
      },
      clear: async () => {
        value = null;
      },
    },
    saves,
    current: () => value,
  };
}

function fakeApi(): { api: LocalApi; calls: Array<{ path: string; body: unknown }> } {
  const calls: Array<{ path: string; body: unknown }> = [];
  const api: LocalApi = {
    request: async <T>(_path: string, init?: { body?: unknown }) => {
      calls.push({ path: _path, body: init?.body });
      return { summary: {} } as T;
    },
  };
  return { api, calls };
}

const backup = { format: "masar-backup", version: 1, workspace: {} };

const cloudResult: CloudRestoreResult = {
  workspaceRevision: 12,
  entities: [
    { entityType: "project", entityId: "project-1", revision: 6 },
    { entityType: "task", entityId: "task-1", revision: 11 },
  ],
};

describe("withSyncPause", () => {
  it("pauses before draining, runs the action and always resumes", async () => {
    const order: string[] = [];
    const setPaused = (paused: boolean) => order.push(`paused:${paused}`);
    const idle = async () => {
      order.push("idle");
    };
    const action = async () => {
      order.push("action");
      return "done";
    };
    await expect(withSyncPause(setPaused, idle, action)).resolves.toBe("done");
    expect(order).toEqual(["paused:true", "idle", "action", "paused:false"]);
  });

  it("resumes sync when the action throws", async () => {
    const order: string[] = [];
    await expect(
      withSyncPause(
        (paused) => order.push(`paused:${paused}`),
        async () => {
          order.push("idle");
        },
        async () => {
          order.push("action");
          throw new Error("boom");
        },
      ),
    ).rejects.toThrow("boom");
    expect(order).toEqual(["paused:true", "idle", "action", "paused:false"]);
  });
});

describe("desktop restore orchestration", () => {
  it("offline restore posts only the backup to the local API", async () => {
    const { api, calls } = fakeApi();
    await restoreLocalWorkspaceOnly(backup, api);
    expect(calls).toEqual([{ path: "/api/backup/restore", body: { backup } }]);
  });

  it("online restore restores the cloud first, then the local mirror with revisions", async () => {
    const { api, calls } = fakeApi();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    const result = await restoreCloudAndLocal(client, backup, api, {
      idempotencyKey: "restore-key",
    });

    expect(client.restoreWorkspace).toHaveBeenCalledWith(backup, "restore-key");
    expect(result).toEqual(cloudResult);
    expect(calls).toEqual([
      {
        path: "/api/backup/restore",
        body: {
          backup,
          revisions: {
            workspaceRevision: 12,
            entities: cloudResult.entities,
          },
        },
      },
    ]);
  });

  it("surfaces a distinct error when the cloud restore succeeds but the local one fails", async () => {
    const { api } = fakeApi();
    api.request = vi.fn().mockRejectedValue(new Error("local boom"));
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };

    const failure = restoreCloudAndLocal(client, backup, api);
    await expect(failure).rejects.toBeInstanceOf(LocalRestoreAfterCloudError);
    await expect(failure).rejects.toMatchObject({
      cloud: cloudResult,
      message: expect.stringContaining("cloud workspace was restored"),
    });
  });

  it("rejects an invalid cloud restore response with a warning-style error", async () => {
    const { api } = fakeApi();
    api.request = vi.fn();
    const journal = memoryJournal();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue({ bogus: true }) };
    const failure = restoreCloudAndLocal(client, backup, api, {
      idempotencyKey: "key-invalid",
      journal: journal.store,
      userId: "user-1",
    });
    await expect(failure).rejects.toBeInstanceOf(LocalRestoreAfterCloudError);
    await expect(failure).rejects.toMatchObject({ cloud: null });
    await expect(failure).rejects.toThrow(/invalid restore response/);
    expect(api.request).not.toHaveBeenCalled();
    // The ambiguous journal is kept so a retry can reuse the idempotency key.
    expect(journal.current()).toMatchObject({
      phase: "cloud-pending",
      id: "key-invalid",
      cloud: null,
    });
  });

  it("propagates cloud restore failures without touching the local API", async () => {
    const { api } = fakeApi();
    api.request = vi.fn();
    const client = {
      restoreWorkspace: vi.fn().mockRejectedValue(new Error("cloud boom")),
    };
    await expect(restoreCloudAndLocal(client, backup, api)).rejects.toThrow("cloud boom");
    expect(api.request).not.toHaveBeenCalled();
  });

  it("persists the cloud result before applying locally and clears the journal on success", async () => {
    const journal = memoryJournal();
    const calls: string[] = [];
    const api: LocalApi = {
      request: async <T>() => {
        calls.push(journal.current()?.phase ?? "cleared");
        expect(journal.current()?.cloud).toEqual(cloudResult);
        return { summary: {} } as T;
      },
    };
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    await restoreCloudAndLocal(client, backup, api, {
      idempotencyKey: "key-123",
      userId: "user-1",
      journal: journal.store,
      onCloudRestored: () => {
        calls.push("snapshot-hook");
      },
    });
    expect(journal.saves.map((entry) => entry.phase)).toEqual(["cloud-pending", "cloud-restored"]);
    expect(calls).toEqual(["snapshot-hook", "cloud-restored"]);
    expect(journal.current()).toBeNull();
  });

  it("keeps the cloud-restored journal when the local apply fails", async () => {
    const journal = memoryJournal();
    const api: LocalApi = {
      request: vi.fn().mockRejectedValue(new Error("local boom")),
    };
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    await expect(
      restoreCloudAndLocal(client, backup, api, {
        idempotencyKey: "key-fail",
        userId: "user-1",
        journal: journal.store,
      }),
    ).rejects.toBeInstanceOf(LocalRestoreAfterCloudError);
    expect(journal.current()).toMatchObject({
      phase: "cloud-restored",
      cloud: cloudResult,
      id: "key-fail",
    });
  });

  it("clears the journal after a definitive cloud rejection but keeps it on an ambiguous failure", async () => {
    const rejected = memoryJournal();
    await expect(
      restoreCloudAndLocal(
        {
          restoreWorkspace: vi.fn().mockRejectedValue(new PremiumApiError("bad backup", 422)),
        },
        backup,
        fakeApi().api,
        { journal: rejected.store, userId: "user-1" },
      ),
    ).rejects.toThrow("bad backup");
    expect(rejected.current()).toBeNull();

    const ambiguous = memoryJournal();
    await expect(
      restoreCloudAndLocal(
        {
          restoreWorkspace: vi.fn().mockRejectedValue(new PremiumApiError("timed out", 0)),
        },
        backup,
        fakeApi().api,
        { journal: ambiguous.store, userId: "user-1" },
      ),
    ).rejects.toThrow("timed out");
    expect(ambiguous.current()).toMatchObject({ phase: "cloud-pending" });
  });

  it("resumes a cloud-restored journal without calling the cloud again", async () => {
    const journal = memoryJournal({
      version: 1,
      id: "journal-1",
      userId: "user-1",
      purpose: "restore",
      phase: "cloud-restored",
      backup,
      cloud: cloudResult,
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:01.000Z",
    });
    const { api, calls } = fakeApi();
    const client = { restoreWorkspace: vi.fn() };
    const result = await resumeOnlineRestore(client, api, {
      userId: "user-1",
      journal: journal.store,
    });
    expect(result).toEqual(cloudResult);
    expect(client.restoreWorkspace).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(journal.current()).toBeNull();
  });

  it("resumes a cloud-pending journal by retrying with the same idempotency key", async () => {
    const journal = memoryJournal({
      version: 1,
      id: "journal-pending",
      userId: "user-1",
      purpose: "restore",
      phase: "cloud-pending",
      backup,
      cloud: null,
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:00.000Z",
    });
    const { api } = fakeApi();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    const result = await resumeOnlineRestore(client, api, {
      userId: "user-1",
      journal: journal.store,
    });
    expect(client.restoreWorkspace).toHaveBeenCalledWith(backup, "journal-pending");
    expect(result).toEqual(cloudResult);
    expect(journal.current()).toBeNull();
  });

  it("refuses to resume another account's restore journal", async () => {
    const journal = memoryJournal({
      version: 1,
      id: "journal-other",
      userId: "user-2",
      purpose: "restore",
      phase: "cloud-restored",
      backup,
      cloud: cloudResult,
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:00.000Z",
    });
    const { api } = fakeApi();
    await expect(
      resumeOnlineRestore({ restoreWorkspace: vi.fn() }, api, {
        userId: "user-1",
        journal: journal.store,
      }),
    ).rejects.toThrow(/different account/);
    expect(journal.current()?.id).toBe("journal-other");
  });

  it("validates cloud restore responses including the snapshot id", () => {
    expect(validateCloudRestoreResult({ workspaceRevision: 1, entities: [] })).toEqual({
      workspaceRevision: 1,
      entities: [],
    });
    expect(
      validateCloudRestoreResult({
        workspaceRevision: 2,
        entities: cloudResult.entities,
        snapshotId: "snap-1",
      }),
    ).toMatchObject({ snapshotId: "snap-1" });
    expect(validateCloudRestoreResult({ workspaceRevision: "2", entities: [] })).toBeNull();
    expect(validateCloudRestoreResult({ bogus: true })).toBeNull();
  });
});

describe("journal resilience", () => {
  it("keeps the cloud-pending journal when the cloud-restored save fails", async () => {
    const journal = memoryJournal();
    journal.store.save = vi.fn().mockImplementation(async (value: RestoreJournal) => {
      if (value.phase === "cloud-restored") throw new Error("disk full");
      journal.saves.push(structuredClone(value));
    });
    const { api } = fakeApi();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    await expect(
      restoreCloudAndLocal(client, backup, api, {
        idempotencyKey: "key-disk",
        userId: "user-1",
        journal: journal.store,
      }),
    ).rejects.toMatchObject({
      name: "LocalRestoreAfterCloudError",
      cloud: cloudResult,
    });
    // The original pending journal with the same idempotency key is still on
    // disk, so a retry replays the stored server result instead of
    // double-restoring.
    expect(journal.saves).toEqual([
      expect.objectContaining({ phase: "cloud-pending", id: "key-disk" }),
    ]);
  });

  it("records the purpose so a recovery undo is never mistaken for a restore", async () => {
    const journal = memoryJournal();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    await restoreCloudAndLocal(client, backup, fakeApi().api, {
      idempotencyKey: "key-purpose",
      userId: "user-1",
      purpose: "recovery",
      journal: journal.store,
    });
    expect(journal.saves.map((entry) => entry.purpose)).toEqual(["recovery", "recovery"]);
  });
});
