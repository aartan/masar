import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalApp } from "@/server/app";
import { getDb } from "@/db";
import { projectInvites, workspaceMeta } from "@/db/schema";
import { getLocalUser } from "@/lib/server/desktop";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const { listNotificationsMock } = vi.hoisted(() => ({
  listNotificationsMock: vi.fn(),
}));

vi.mock("@/lib/server/premium-collaboration", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/server/premium-collaboration")>();
  return {
    ...original,
    collaborationEnabled: () => true,
    collaborationClientFromEnv: () => ({ listNotifications: listNotificationsMock }),
  };
});

let test: TestDatabase;
let app: ReturnType<typeof createLocalApp>;

function remoteNotification(id: string) {
  return {
    id,
    type: "comment",
    actorName: "Alice",
    projectId: "project-1",
    projectName: "Shared",
    entityType: "task",
    entityId: `task-${id}`,
    commentId: `comment-${id}`,
    createdAt: "2026-06-01T12:00:00.000Z",
  };
}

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
  listNotificationsMock.mockReset();
  listNotificationsMock.mockResolvedValue([
    remoteNotification("n-1"),
    remoteNotification("n-2"),
    remoteNotification("n-3"),
  ]);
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

async function storedLocalState(): Promise<{ read: string[]; dismissed: string[] }> {
  const rows = await test.db.select().from(workspaceMeta);
  const valueOf = (key: string) => {
    const row = rows.find((entry) => entry.key === key);
    return row ? (JSON.parse(row.value) as string[]) : [];
  };
  return { read: valueOf("notifications:read"), dismissed: valueOf("notifications:dismissed") };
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
  });

  it("keeps dismissal independent of read state", async () => {
    // Dismiss an unread notification: it disappears from the list but must
    // not appear in the read set.
    await request("/api/notifications/n-3/dismiss", { method: "POST" });

    const state = await storedLocalState();
    expect(state.dismissed).toContain("n-3");
    expect(state.read).not.toContain("n-3");

    // Marking another notification as read never touches the dismissed set.
    await request("/api/notifications/n-1/read", { method: "POST" });
    const after = await storedLocalState();
    expect(after.read).toContain("n-1");
    expect(after.dismissed).toContain("n-3");
    expect(after.dismissed).not.toContain("n-1");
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
    const state = await storedLocalState();
    expect(state.dismissed).toEqual(["n-1"]);
  });

  it("marks all listed notifications read from client-provided ids without refetching", async () => {
    const response = await request("/api/notifications/read-all", {
      method: "POST",
      body: JSON.stringify({ ids: ["n-1", "n-2", "n-3"] }),
    });
    expect(response.status).toBe(200);
    // The premium list is not refetched when the client supplies the ids.
    expect(listNotificationsMock).not.toHaveBeenCalled();

    const list = await request("/api/notifications");
    const body = await json<{ notifications: Array<{ id: string; read: boolean }> }>(list);
    expect(body.notifications.every((notification) => notification.read)).toBe(true);
  });

  it("still marks every listed notification read without ids", async () => {
    const response = await request("/api/notifications/read-all", { method: "POST" });
    expect(response.status).toBe(200);
    expect(listNotificationsMock).toHaveBeenCalled();

    const state = await storedLocalState();
    expect(state.read).toEqual(expect.arrayContaining(["n-1", "n-2", "n-3"]));
  });

  it("prunes stale read and dismissed ids that left the remote window", async () => {
    await test.db.insert(workspaceMeta).values([
      { key: "notifications:read", value: JSON.stringify(["n-1", "stale-read"]) },
      { key: "notifications:dismissed", value: JSON.stringify(["stale-dismissed"]) },
    ]);

    await request("/api/notifications");

    const state = await storedLocalState();
    expect(state.read).toEqual(["n-1"]);
    expect(state.dismissed).toEqual([]);
  });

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

  it("dismisses an invitation notification without accepting or declining the invitation", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    listNotificationsMock.mockResolvedValue([
      {
        ...remoteNotification("n-1"),
        id: "inv-notif-1",
        type: "invite",
        projectId: "project-1",
        projectName: "Team Alpha",
        entityType: null,
        entityId: null,
        commentId: null,
      },
    ]);

    const dismiss = await request("/api/notifications/inv-notif-1/dismiss", {
      method: "POST",
      body: JSON.stringify({ inviteId: "inv-1" }),
    });
    expect(dismiss.status).toBe(200);

    // The invitation itself is untouched: it stays pending.
    const invites = await test.db.select().from(projectInvites);
    expect(invites).toHaveLength(1);

    // The notification is hidden and the invitation identity is dismissed.
    const response = await request("/api/notifications");
    const body = await json<{
      notifications: Array<{ id: string }>;
      dismissedInviteIds: string[];
    }>(response);
    expect(body.notifications).toEqual([]);
    expect(body.dismissedInviteIds).toEqual(["inv-1"]);
  });

  it("keeps invitation dismissal across sync cycles, restarts and window churn", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    listNotificationsMock.mockResolvedValue([
      {
        ...remoteNotification("n-1"),
        id: "inv-notif-1",
        type: "invite",
        projectId: "project-1",
        projectName: "Team Alpha",
        entityType: null,
        entityId: null,
        commentId: null,
      },
    ]);
    await request("/api/notifications/inv-notif-1/dismiss", {
      method: "POST",
      body: JSON.stringify({ inviteId: "inv-1" }),
    });

    // The remote window changes completely (newer notifications arrive): the
    // plain notification id is pruned, but the invitation dismissal survives.
    listNotificationsMock.mockResolvedValue([remoteNotification("n-9")]);
    const after = await request("/api/notifications");
    const body = await json<{ dismissedInviteIds: string[] }>(after);
    expect(body.dismissedInviteIds).toEqual(["inv-1"]);
    const state = await storedLocalState();
    expect(state.dismissed).toEqual(["invite:inv-1"]);
  });

  it("hides a remote invitation row when only the invitation identity was dismissed", async () => {
    await test.db.insert(projectInvites).values(inviteRow("inv-1", "project-1"));
    listNotificationsMock.mockResolvedValue([
      {
        ...remoteNotification("n-1"),
        id: "inv-notif-1",
        type: "invite",
        projectId: "project-1",
        projectName: "Team Alpha",
        entityType: null,
        entityId: null,
        commentId: null,
      },
    ]);

    // The synthesized row is dismissed by its own id (invite:<inviteId>).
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
    // A previous invitation for this project was dismissed long ago.
    await test.db
      .insert(workspaceMeta)
      .values([{ key: "notifications:dismissed", value: JSON.stringify(["invite:inv-1"]) }]);
    listNotificationsMock.mockResolvedValue([
      {
        ...remoteNotification("n-1"),
        id: "inv-notif-2",
        type: "invite",
        projectId: "project-1",
        projectName: "Team Alpha",
        entityType: null,
        entityId: null,
        commentId: null,
      },
    ]);

    const response = await request("/api/notifications");
    const body = await json<{ notifications: Array<{ id: string }> }>(response);
    expect(body.notifications.map((notification) => notification.id)).toEqual(["inv-notif-2"]);
  });
});
