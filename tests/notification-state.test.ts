import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalApp } from "@/server/app";
import { getDb } from "@/db";
import { notificationStates, projectInvites, workspaceMeta } from "@/db/schema";
import { getLocalUser } from "@/lib/server/desktop";
import { FakeNotificationCloud, remoteNotification } from "./helpers/notification-cloud";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const { clientRef } = vi.hoisted(() => ({
  clientRef: { current: null as ReturnType<FakeNotificationCloud["toClient"]> | null },
}));

vi.mock("@/lib/server/premium-collaboration", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/server/premium-collaboration")>();
  return {
    ...original,
    collaborationEnabled: () => true,
    collaborationClientFromEnv: () => clientRef.current,
  };
});

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;
let cloud: FakeNotificationCloud;

beforeAll(async () => {
  test = await createTestDatabase();
  process.env.DATABASE_URL = test.url;
  process.env.MASAR_SYNC_USER_ID = "account-route-test";
  getDb();
  await getLocalUser();
  app = createLocalApp();
});

afterAll(async () => {
  await test.close();
  delete process.env.DATABASE_URL;
  delete process.env.MASAR_SYNC_USER_ID;
});

beforeEach(async () => {
  cloud = new FakeNotificationCloud();
  cloud.seed(remoteNotification("n-1"));
  cloud.seed(remoteNotification("n-2"));
  cloud.seed(remoteNotification("n-3"));
  clientRef.current = cloud.toClient();
  await test.db.delete(notificationStates);
  await test.db.delete(workspaceMeta);
  await test.db.delete(projectInvites);
});

afterEach(() => {
  vi.restoreAllMocks();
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

function inviteRow(id: string, projectId: string) {
  return {
    id,
    projectId,
    projectName: "Team Alpha",
    email: "you@example.test",
    role: "editor",
    inviterName: "Alice",
    expiresAt: new Date("2026-07-01T12:00:00.000Z"),
  };
}

function inviteNotification(id: string, projectId = "project-1") {
  return {
    ...remoteNotification(id),
    id,
    type: "invite",
    projectId,
    projectName: "Team Alpha",
    entityType: null,
    entityId: null,
    commentId: null,
  };
}

describe("notification local state routes", () => {
  it("returns the remote list with read flags and hides dismissed notifications", async () => {
    await request("/api/notifications/n-1/read", { method: "POST" });
    await request("/api/notifications/n-2/dismiss", { method: "POST" });

    const response = await request("/api/notifications");
    expect(response.status).toBe(200);
    const body = await json<{
      notifications: Array<{ id: string; read: boolean }>;
    }>(response);
    expect(body.notifications.map((notification) => notification.id)).toEqual(["n-1", "n-3"]);
    expect(body.notifications.find((notification) => notification.id === "n-1")!.read).toBe(true);
    expect(body.notifications.find((notification) => notification.id === "n-3")!.read).toBe(false);
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
  });

  it("keeps dismissal independent from read state", async () => {
    await request("/api/notifications/n-3/dismiss", { method: "POST" });

    expect(cloud.dismissedIds.has("n-3")).toBe(true);
    expect(cloud.readIds.has("n-3")).toBe(false);

    await request("/api/notifications/n-1/read", { method: "POST" });
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-3")).toBe(true);
    expect(cloud.dismissedIds.has("n-1")).toBe(false);
  });

  it("dismisses exactly the notifications marked read when ids are provided", async () => {
    await request("/api/notifications/n-1/read", { method: "POST" });
    await request("/api/notifications/dismiss-read", {
      method: "POST",
      body: JSON.stringify({ ids: ["n-1"] }),
    });

    const response = await request("/api/notifications");
    const body = await json<{ notifications: Array<{ id: string }> }>(response);
    expect(body.notifications.map((notification) => notification.id)).toEqual(["n-2", "n-3"]);
    expect(cloud.dismissedIds.has("n-1")).toBe(true);
  });

  it("marks all listed notifications read from client-provided ids without refetching", async () => {
    const listCalls = cloud.stateCalls.length;
    const response = await request("/api/notifications/read-all", {
      method: "POST",
      body: JSON.stringify({ ids: ["n-1", "n-2", "n-3"] }),
    });
    expect(response.status).toBe(200);

    const list = await request("/api/notifications");
    const body = await json<{ notifications: Array<{ id: string; read: boolean }> }>(list);
    expect(body.notifications.every((notification) => notification.read)).toBe(true);
    expect(cloud.stateCalls.length).toBe(listCalls + 1);
    expect(cloud.readIds).toEqual(new Set(["n-1", "n-2", "n-3"]));
  });

  it("still marks every listed notification read without ids", async () => {
    const response = await request("/api/notifications/read-all", { method: "POST" });
    expect(response.status).toBe(200);
    expect(cloud.readIds).toEqual(new Set(["n-1", "n-2", "n-3"]));
  });

  it("imports legacy workspace state once and uploads it additively", async () => {
    await test.db.insert(workspaceMeta).values([
      { key: "notifications:read", value: JSON.stringify(["n-1"]) },
      { key: "notifications:dismissed", value: JSON.stringify(["n-2", "invite:inv-legacy"]) },
    ]);

    const response = await request("/api/notifications");
    const body = await json<{
      notifications: Array<{ id: string; read: boolean }>;
      dismissedInviteIds: string[];
    }>(response);
    expect(body.notifications.map((notification) => notification.id)).toEqual(["n-1", "n-3"]);
    expect(body.notifications.find((notification) => notification.id === "n-1")!.read).toBe(true);
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
    expect(body.dismissedInviteIds).toContain("inv-legacy");

    // Importing again never duplicates or overwrites cloud state.
    const callsBefore = cloud.stateCalls.length;
    await request("/api/notifications");
    expect(cloud.stateCalls.length).toBe(callsBefore);
  });

  it("keeps pending work queued when cloud writes fail and flushes it later", async () => {
    await request("/api/notifications");
    cloud.failStateWrites = true;
    await request("/api/notifications/n-1/read", { method: "POST" });
    await request("/api/notifications/n-2/dismiss", { method: "POST" });

    expect(cloud.readIds.has("n-1")).toBe(false);
    const pending = await test.db.select().from(notificationStates);
    expect(
      pending
        .filter((row) => row.pending)
        .map((row) => row.targetId)
        .sort(),
    ).toEqual(["n-1", "n-2"]);

    const offline = await request("/api/notifications");
    const offlineBody = await json<{ notifications: Array<{ id: string; read: boolean }> }>(
      offline,
    );
    expect(offlineBody.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(offlineBody.notifications.map((row) => row.id)).not.toContain("n-2");

    cloud.failStateWrites = false;
    await request("/api/notifications");
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
    const after = await test.db.select().from(notificationStates);
    expect(after.every((row) => !row.pending)).toBe(true);
  });

  it("keeps local state visible against an older server and flushes after upgrade", async () => {
    cloud.notificationStateCapability = false;
    const initial = await request("/api/notifications");
    expect(initial.status).toBe(200);

    await request("/api/notifications/n-1/read", { method: "POST" });
    await request("/api/notifications/n-2/dismiss", { method: "POST" });
    expect(cloud.stateCalls).toHaveLength(0);

    const fallback = await request("/api/notifications");
    const fallbackBody = await json<{
      notifications: Array<{ id: string; read: boolean }>;
    }>(fallback);
    expect(fallbackBody.notifications.map((row) => row.id)).toEqual(["n-1", "n-3"]);
    expect(fallbackBody.notifications.find((row) => row.id === "n-1")?.read).toBe(true);

    cloud.notificationStateCapability = true;
    await request("/api/notifications");
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
  });

  it("dismisses an invitation notification without accepting or declining the invitation", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    cloud.notifications = [inviteNotification("inv-notif-1")];

    const dismiss = await request("/api/notifications/inv-notif-1/dismiss", {
      method: "POST",
      body: JSON.stringify({ inviteId: "inv-1" }),
    });
    expect(dismiss.status).toBe(200);

    const invites = await test.db.select().from(projectInvites);
    expect(invites).toHaveLength(1);
    expect(cloud.dismissedIds.has("inv-notif-1")).toBe(true);
    expect(cloud.dismissedInviteIds.has("inv-1")).toBe(true);

    const response = await request("/api/notifications");
    const body = await json<{
      notifications: Array<{ id: string }>;
      dismissedInviteIds: string[];
    }>(response);
    expect(body.notifications).toEqual([]);
    expect(body.dismissedInviteIds).toEqual(["inv-1"]);
  });

  it("keeps invitation dismissal across window churn and notification removal", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    cloud.notifications = [inviteNotification("inv-notif-1")];
    await request("/api/notifications/inv-notif-1/dismiss", {
      method: "POST",
      body: JSON.stringify({ inviteId: "inv-1" }),
    });

    cloud.notifications = [remoteNotification("n-9")];
    const after = await request("/api/notifications");
    const body = await json<{ dismissedInviteIds: string[] }>(after);
    expect(body.dismissedInviteIds).toEqual(["inv-1"]);
  });

  it("hides a remote invitation row when only the invitation identity was dismissed", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    cloud.notifications = [inviteNotification("inv-notif-1")];

    await request("/api/notifications/invite:inv-1/dismiss", {
      method: "POST",
      body: JSON.stringify({ inviteId: "inv-1" }),
    });

    const response = await request("/api/notifications");
    const body = await json<{
      notifications: Array<{ id: string; type: string }>;
      dismissedInviteIds: string[];
    }>(response);
    expect(body.notifications).toEqual([]);
    expect(body.dismissedInviteIds).toEqual(["inv-1"]);
  });

  it("still shows a brand-new invitation for the same project", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-2", "project-1"));
    await test.db
      .insert(workspaceMeta)
      .values([{ key: "notifications:dismissed", value: JSON.stringify(["invite:inv-1"]) }]);
    cloud.notifications = [inviteNotification("inv-notif-2")];

    const response = await request("/api/notifications");
    const body = await json<{ notifications: Array<{ id: string }> }>(response);
    expect(body.notifications.map((notification) => notification.id)).toEqual(["inv-notif-2"]);
  });
});
