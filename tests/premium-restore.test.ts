import { describe, expect, it, vi } from "vitest";

import {
  LocalRestoreAfterCloudError,
  restoreCloudAndLocal,
  restoreLocalWorkspaceOnly,
  type CloudRestoreResult,
  type LocalApi,
} from "../desktop/src/premium/restore";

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

describe("desktop restore orchestration", () => {
  it("offline restore posts only the backup to the local API", async () => {
    const { api, calls } = fakeApi();
    await restoreLocalWorkspaceOnly(backup, api);
    expect(calls).toEqual([{ path: "/api/backup/restore", body: { backup } }]);
  });

  it("online restore restores the cloud first, then the local mirror with revisions", async () => {
    const { api, calls } = fakeApi();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue(cloudResult) };
    const result = await restoreCloudAndLocal(client, backup, api);

    expect(client.restoreWorkspace).toHaveBeenCalledWith(backup);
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

  it("rejects an invalid cloud restore response", async () => {
    const { api } = fakeApi();
    const client = { restoreWorkspace: vi.fn().mockResolvedValue({ bogus: true }) };
    await expect(restoreCloudAndLocal(client, backup, api)).rejects.toThrow(
      /invalid restore response/,
    );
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
});
