import { afterEach, describe, expect, it } from "vitest";

import { notificationStates, workspaceMeta } from "@/db/schema";
import {
  dismissNotifications,
  loadNotificationFeed,
  markNotificationsRead,
} from "@/lib/server/notifications";
import { FakeNotificationCloud, remoteNotification } from "./helpers/notification-cloud";
import { createTestDatabase, type TestDatabase } from "./helpers/test-db";

const databases: TestDatabase[] = [];

async function freshDatabase() {
  const database = await createTestDatabase();
  databases.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

function cloudWithThreeNotifications() {
  const cloud = new FakeNotificationCloud();
  cloud.seed(remoteNotification("n-1"));
  cloud.seed(remoteNotification("n-2"));
  cloud.seed(remoteNotification("n-3"));
  return cloud;
}

describe("cloud-backed notification reconciliation", () => {
  it("restores read and dismissed state on a fresh installation", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const firstInstall = await freshDatabase();

    await loadNotificationFeed(firstInstall.db, client, { accountId: "alice" });
    await markNotificationsRead(firstInstall.db, ["n-1"], { client, accountId: "alice" });
    await dismissNotifications(firstInstall.db, ["n-2"], null, { client, accountId: "alice" });
    await dismissNotifications(firstInstall.db, ["invite:inv-1"], "inv-1", {
      client,
      accountId: "alice",
    });
    await firstInstall.close();

    // A completely new local database has no pending or known state.
    const reinstalled = await freshDatabase();
    const feed = await loadNotificationFeed(reinstalled.db, client, { accountId: "alice" });
    expect(feed.notifications.map((row) => row.id)).toEqual(["n-1", "n-3"]);
    expect(feed.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(feed.notifications.find((row) => row.id === "n-3")?.read).toBe(false);
    expect(feed.dismissedInviteIds).toContain("inv-1");

    // State updates never create duplicate delivery rows.
    cloud.seed(remoteNotification("n-4"));
    const withNew = await loadNotificationFeed(reinstalled.db, client, { accountId: "alice" });
    expect(withNew.notifications.map((row) => row.id).sort()).toEqual(["n-1", "n-3", "n-4"]);
    expect(withNew.notifications.find((row) => row.id === "n-4")?.read).toBe(false);
  });

  it("queues offline state, keeps it across retrieval, and reconciles to another device", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const laptop = await freshDatabase();
    const tablet = await freshDatabase();

    await loadNotificationFeed(laptop.db, client, { accountId: "alice" });
    await loadNotificationFeed(tablet.db, client, { accountId: "alice" });

    cloud.failStateWrites = true;
    await markNotificationsRead(laptop.db, ["n-1"], { client, accountId: "alice" });
    await dismissNotifications(laptop.db, ["n-2"], null, { client, accountId: "alice" });

    expect(cloud.readIds.has("n-1")).toBe(false);
    const pendingRows = await laptop.db.select().from(notificationStates);
    expect(
      pendingRows
        .filter((row) => row.pending)
        .map((row) => row.targetId)
        .sort(),
    ).toEqual(["n-1", "n-2"]);

    // A fully offline retrieval fails without discarding the queue.
    cloud.failReads = true;
    await expect(loadNotificationFeed(laptop.db, client, { accountId: "alice" })).rejects.toThrow();
    const stillPending = await laptop.db.select().from(notificationStates);
    expect(stillPending.filter((row) => row.pending)).toHaveLength(2);
    cloud.failReads = false;

    // The offline device still reflects the unconfirmed local changes.
    const localFeed = await loadNotificationFeed(laptop.db, client, { accountId: "alice" });
    expect(localFeed.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(localFeed.notifications.map((row) => row.id)).not.toContain("n-2");

    // Another device cannot see anything until server persistence succeeds.
    const otherDeviceFeed = await loadNotificationFeed(tablet.db, client, {
      accountId: "alice",
    });
    expect(otherDeviceFeed.notifications.find((row) => row.id === "n-1")?.read).toBe(false);
    expect(otherDeviceFeed.notifications.map((row) => row.id)).toContain("n-2");

    cloud.failStateWrites = false;
    await loadNotificationFeed(laptop.db, client, { accountId: "alice" });
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
    const acknowledged = await laptop.db.select().from(notificationStates);
    expect(acknowledged.every((row) => !row.pending)).toBe(true);

    const reconciled = await loadNotificationFeed(tablet.db, client, { accountId: "alice" });
    expect(reconciled.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(reconciled.notifications.map((row) => row.id)).not.toContain("n-2");
  });

  it("keeps pending work after a lost acknowledgement and retries idempotently", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const database = await freshDatabase();

    cloud.failStateAfterCommit = true;
    await markNotificationsRead(database.db, ["n-1"], { client, accountId: "alice" });
    expect(cloud.readIds.has("n-1")).toBe(true);
    const afterLostResponse = await database.db.select().from(notificationStates);
    expect(afterLostResponse.find((row) => row.targetId === "n-1")?.pending).toBe(true);

    cloud.failStateAfterCommit = false;
    await markNotificationsRead(database.db, ["n-1"], { client, accountId: "alice" });
    await loadNotificationFeed(database.db, client, { accountId: "alice" });
    const afterRetry = await database.db.select().from(notificationStates);
    expect(afterRetry.find((row) => row.targetId === "n-1")?.pending).toBe(false);
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.notifications.filter((row) => row.id === "n-1")).toHaveLength(1);
  });

  it("never lets a stale retrieval downgrade acknowledged local state", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const database = await freshDatabase();

    await markNotificationsRead(database.db, ["n-1"], { client, accountId: "alice" });
    await dismissNotifications(database.db, ["n-2"], null, { client, accountId: "alice" });

    const realList = client.listNotifications;
    client.listNotifications = async () => ({
      notifications: cloud.notifications.map((notification) => ({
        ...notification,
        read: false,
      })),
      dismissedInviteIds: [],
    });
    const stale = await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(stale.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(stale.notifications.map((row) => row.id)).not.toContain("n-2");
    client.listNotifications = realList;
  });

  it("merges legacy local state additively without clearing existing cloud state", async () => {
    const cloud = cloudWithThreeNotifications();
    cloud.markReadOnServer(["n-2"]);
    cloud.dismissOnServer(["n-1"]);
    const client = cloud.toClient();
    const database = await freshDatabase();

    const oversized = "x".repeat(121);
    await database.db.insert(workspaceMeta).values([
      { key: "notifications:read", value: JSON.stringify(["n-1", "n-3", oversized]) },
      { key: "notifications:dismissed", value: JSON.stringify(["n-2", "invite:inv-legacy"]) },
    ]);

    const feed = await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(cloud.readIds).toEqual(new Set(["n-1", "n-2", "n-3"]));
    expect(cloud.dismissedIds).toEqual(new Set(["n-1", "n-2"]));
    expect(cloud.dismissedInviteIds.has("inv-legacy")).toBe(true);
    expect(cloud.stateCalls.flatMap((call) => call.readIds ?? [])).not.toContain(oversized);
    expect(feed.notifications.map((row) => row.id)).toEqual(["n-3"]);
    expect(feed.notifications[0]?.read).toBe(true);
    expect(cloud.notifications).toHaveLength(3);
  });

  it("falls back to local state on an older server and catches up after an upgrade", async () => {
    const cloud = cloudWithThreeNotifications();
    cloud.notificationStateCapability = false;
    const client = cloud.toClient();
    const database = await freshDatabase();

    await loadNotificationFeed(database.db, client, { accountId: "alice" });
    await markNotificationsRead(database.db, ["n-1"], { client, accountId: "alice" });
    await dismissNotifications(database.db, ["n-2"], null, { client, accountId: "alice" });
    expect(cloud.stateCalls).toHaveLength(0);

    const fallback = await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(fallback.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(fallback.notifications.map((row) => row.id)).not.toContain("n-2");
    const queued = await database.db.select().from(notificationStates);
    expect(queued.every((row) => row.pending)).toBe(true);

    cloud.notificationStateCapability = true;
    await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(cloud.readIds.has("n-1")).toBe(true);
    expect(cloud.dismissedIds.has("n-2")).toBe(true);
    const flushed = await database.db.select().from(notificationStates);
    expect(flushed.every((row) => !row.pending)).toBe(true);
  });

  it("never imports one account's legacy state into another account's queue", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const database = await freshDatabase();
    await database.db
      .insert(workspaceMeta)
      .values([{ key: "notifications:read", value: JSON.stringify(["n-1"]) }]);

    await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(cloud.readIds.has("n-1")).toBe(true);
    cloud.stateCalls.length = 0;

    await loadNotificationFeed(database.db, client, { accountId: "bob" });
    const rows = await database.db.select().from(notificationStates);
    expect(rows.filter((row) => row.accountId === "bob" && row.pending)).toEqual([]);
    expect(cloud.stateCalls).toHaveLength(0);
  });

  it("isolates locally persisted pending queues and state by account", async () => {
    const cloud = cloudWithThreeNotifications();
    const client = cloud.toClient();
    const database = await freshDatabase();

    cloud.failStateWrites = true;
    await markNotificationsRead(database.db, ["n-1"], { client, accountId: "alice" });
    await markNotificationsRead(database.db, ["n-2"], { client, accountId: "bob" });
    const rows = await database.db.select().from(notificationStates);
    expect(rows.find((row) => row.targetId === "n-1")?.accountId).toBe("alice");
    expect(rows.find((row) => row.targetId === "n-2")?.accountId).toBe("bob");

    const aliceFeed = await loadNotificationFeed(database.db, client, { accountId: "alice" });
    const bobFeed = await loadNotificationFeed(database.db, client, { accountId: "bob" });
    expect(aliceFeed.notifications.find((row) => row.id === "n-1")?.read).toBe(true);
    expect(aliceFeed.notifications.find((row) => row.id === "n-2")?.read).toBe(false);
    expect(bobFeed.notifications.find((row) => row.id === "n-2")?.read).toBe(true);
    expect(bobFeed.notifications.find((row) => row.id === "n-1")?.read).toBe(false);

    cloud.failStateWrites = false;
    const callsBefore = cloud.stateCalls.length;
    await loadNotificationFeed(database.db, client, { accountId: "bob" });
    expect(cloud.stateCalls.slice(callsBefore).flatMap((call) => call.readIds ?? [])).toEqual([
      "n-2",
    ]);
    const alicePending = await database.db.select().from(notificationStates);
    expect(
      alicePending.find((row) => row.accountId === "alice" && row.targetId === "n-1")?.pending,
    ).toBe(true);
    expect(
      alicePending.find((row) => row.accountId === "bob" && row.targetId === "n-2")?.pending,
    ).toBe(false);

    await loadNotificationFeed(database.db, client, { accountId: "alice" });
    expect(cloud.readIds.has("n-1")).toBe(true);
  });
});
