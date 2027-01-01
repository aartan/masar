import { and, eq, inArray } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { notificationStates, workspaceMeta } from "@/db/schema";
import { inviteIdFromNotificationId, isInviteNotificationId } from "@/lib/notification-ids";
import { cachedInvites, workspaceUserId } from "@/lib/server/collaboration";
import type {
  CollaborationClient,
  RemoteNotification,
  RemoteNotificationFeed,
} from "@/lib/server/premium-collaboration";
import { ApiError } from "@/lib/api";

/**
 * Account-scoped notification state. The premium API is authoritative once it
 * advertises notification-state support; this module keeps local rows as a
 * monotonic overlay and a durable pending queue for offline changes. Pending
 * flags are cleared only after the cloud acknowledges them, and acknowledged
 * rows stay so a stale retrieval can never revert a read or dismissal. Older
 * servers keep the previous device-local behaviour by never flushing the queue.
 */

export interface NotificationWithRead extends RemoteNotification {
  read: boolean;
}

type StateKind = "read" | "dismissed" | "invite_dismissed";

interface StateEntry {
  kind: StateKind;
  targetId: string;
}

interface NotificationStoreOptions {
  client?: CollaborationClient | null;
  accountId?: string;
}

const LEGACY_READ_KEY = "notifications:read";
const LEGACY_DISMISSED_KEY = "notifications:dismissed";
// Legacy arrays are database-global and predate account-scoped state, so the
// one-time import marker is global too: a reused database never imports one
// account's legacy ids into another account.
const LEGACY_MIGRATED_KEY = "notifications:legacy-imported";
const CLOUD_SUPPORT_PREFIX = "notifications:cloud-state-support:";

function currentAccountId(): string {
  return workspaceUserId() ?? process.env.MASAR_SYNC_SCOPE?.trim() ?? "local";
}

function nonEmptyIds(ids: string[]): string[] {
  // Match the premium API's id bound so one malformed legacy value cannot
  // make the state endpoint reject and block the whole pending batch.
  return [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0 && id.length <= 120))];
}

async function readMeta(database: AppDatabase, key: string): Promise<string | null> {
  const [row] = await database
    .select({ value: workspaceMeta.value })
    .from(workspaceMeta)
    .where(eq(workspaceMeta.key, key))
    .limit(1);
  return row?.value ?? null;
}

async function writeMeta(database: AppDatabase, key: string, value: string): Promise<void> {
  await database
    .insert(workspaceMeta)
    .values({ key, value })
    .onConflictDoUpdate({ target: workspaceMeta.key, set: { value } });
}

/**
 * Serialise notification operations per database and account. This keeps a
 * retrieval from being generated before a local mutation and returned after
 * it, while the monotonic local overlay below protects against stale cloud
 * snapshots observed across devices.
 */
const notificationLocks = new WeakMap<AppDatabase, Map<string, Promise<unknown>>>();

async function withNotificationLock<T>(
  database: AppDatabase,
  accountId: string,
  task: () => Promise<T>,
): Promise<T> {
  let byAccount = notificationLocks.get(database);
  if (!byAccount) {
    byAccount = new Map();
    notificationLocks.set(database, byAccount);
  }
  const previous = byAccount.get(accountId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  byAccount.set(accountId, run);
  try {
    return await run;
  } finally {
    if (byAccount.get(accountId) === run) byAccount.delete(accountId);
  }
}

function parseLegacyIds(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0 && entry.length <= 120)
      : [];
  } catch {
    return [];
  }
}

/**
 * Move pre-cloud workspace_meta state into the account's durable local state.
 * The conversion is one-time and additive; these rows enter the pending queue
 * so a state-capable server receives them, while older servers continue to
 * read them through the same local overlay.
 */
async function migrateLegacyLocalState(database: AppDatabase, accountId: string): Promise<void> {
  const markerKey = LEGACY_MIGRATED_KEY;
  if ((await readMeta(database, markerKey)) === "true") return;

  await database.transaction(async (tx) => {
    const [alreadyMigrated] = await tx
      .select({ value: workspaceMeta.value })
      .from(workspaceMeta)
      .where(eq(workspaceMeta.key, markerKey))
      .limit(1);
    if (alreadyMigrated?.value === "true") return;
    const rows = await tx
      .select({ key: workspaceMeta.key, value: workspaceMeta.value })
      .from(workspaceMeta)
      .where(inArray(workspaceMeta.key, [LEGACY_READ_KEY, LEGACY_DISMISSED_KEY]));
    const valueOf = (key: string) => rows.find((row) => row.key === key)?.value;
    const entries: StateEntry[] = [];
    for (const id of parseLegacyIds(valueOf(LEGACY_READ_KEY))) {
      if (!isInviteNotificationId(id)) entries.push({ kind: "read", targetId: id });
    }
    for (const id of parseLegacyIds(valueOf(LEGACY_DISMISSED_KEY))) {
      const inviteId = inviteIdFromNotificationId(id);
      entries.push(
        inviteId !== null
          ? { kind: "invite_dismissed", targetId: inviteId }
          : { kind: "dismissed", targetId: id },
      );
    }
    const seen = new Set<string>();
    for (const entry of entries) {
      const key = `${entry.kind}:${entry.targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await tx
        .insert(notificationStates)
        .values({ accountId, ...entry, pending: true })
        .onConflictDoNothing();
    }
    await tx
      .insert(workspaceMeta)
      .values({ key: markerKey, value: "true" })
      .onConflictDoUpdate({ target: workspaceMeta.key, set: { value: "true" } });
  });
}

async function recordLocalState(
  database: AppDatabase,
  accountId: string,
  entries: StateEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const now = new Date();
  await database.transaction(async (tx) => {
    for (const { kind, targetId } of entries) {
      await tx
        .insert(notificationStates)
        .values({ accountId, kind, targetId, pending: true, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: [
            notificationStates.accountId,
            notificationStates.kind,
            notificationStates.targetId,
          ],
          set: { pending: true, updatedAt: now },
        });
    }
  });
}

/**
 * Send all pending changes and clear `pending` only after the server confirms
 * persistence. A failure leaves every row queued for the next attempt.
 */
async function flushPendingState(
  database: AppDatabase,
  accountId: string,
  client: CollaborationClient,
): Promise<void> {
  const rows = await database
    .select({
      kind: notificationStates.kind,
      targetId: notificationStates.targetId,
    })
    .from(notificationStates)
    .where(and(eq(notificationStates.accountId, accountId), eq(notificationStates.pending, true)))
    .orderBy(notificationStates.createdAt);
  if (rows.length === 0) return;

  // The server caps each id array at 500. Chunking also lets a later failure
  // leave only unconfirmed rows queued after earlier chunks were acknowledged.
  for (let offset = 0; offset < rows.length; offset += 500) {
    const batch = rows.slice(offset, offset + 500);
    const update = {
      readIds: batch.filter((row) => row.kind === "read").map((row) => row.targetId),
      dismissedIds: batch.filter((row) => row.kind === "dismissed").map((row) => row.targetId),
      dismissedInviteIds: batch
        .filter((row) => row.kind === "invite_dismissed")
        .map((row) => row.targetId),
    };
    await client.applyNotificationState(update);

    const now = new Date();
    await database.transaction(async (tx) => {
      for (const row of batch) {
        await tx
          .update(notificationStates)
          .set({ pending: false, updatedAt: now })
          .where(
            and(
              eq(notificationStates.accountId, accountId),
              eq(notificationStates.kind, row.kind),
              eq(notificationStates.targetId, row.targetId),
              eq(notificationStates.pending, true),
            ),
          );
      }
    });
  }
}

async function flushBestEffort(
  database: AppDatabase,
  accountId: string,
  client: CollaborationClient | null | undefined,
): Promise<void> {
  if (!client || typeof client.applyNotificationState !== "function") return;
  const support = await readMeta(database, `${CLOUD_SUPPORT_PREFIX}${accountId}`);
  if (support === "false") return;
  try {
    await flushPendingState(database, accountId, client);
  } catch {
    // Offline-first: pending rows remain durable until a later confirmation.
  }
}

/**
 * A missing capability means an older server; fall back to local-only state.
 * A transport failure preserves the last known capability so offline actions
 * still queue and retry on reconnect.
 */
async function probeCloudSupport(
  database: AppDatabase,
  accountId: string,
  client: CollaborationClient,
): Promise<boolean> {
  const key = `${CLOUD_SUPPORT_PREFIX}${accountId}`;
  const cached = (await readMeta(database, key)) === "true";
  let supported = cached;
  try {
    const capabilities =
      typeof client.capabilities === "function" ? await client.capabilities() : null;
    supported = capabilities?.notificationState === true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
      supported = false;
    } else {
      return cached;
    }
  }
  await writeMeta(database, key, String(supported));
  return supported;
}

function normalizeFeed(
  feed: RemoteNotificationFeed | RemoteNotification[],
): RemoteNotificationFeed {
  return Array.isArray(feed) ? { notifications: feed } : feed;
}

async function mergeLocalState(
  database: AppDatabase,
  accountId: string,
  notifications: RemoteNotification[],
  serverDismissedInviteIds: string[],
  seedServerKnown: boolean,
): Promise<{ notifications: NotificationWithRead[]; dismissedInviteIds: string[] }> {
  const rows = await database
    .select({ kind: notificationStates.kind, targetId: notificationStates.targetId })
    .from(notificationStates)
    .where(eq(notificationStates.accountId, accountId));
  const idsOf = (kind: StateKind) =>
    new Set(rows.filter((row) => row.kind === kind).map((row) => row.targetId));
  const read = idsOf("read");
  const dismissed = idsOf("dismissed");
  const inviteDismissed = idsOf("invite_dismissed");
  const dismissedInviteIds = new Set([...serverDismissedInviteIds, ...inviteDismissed]);

  if (seedServerKnown) {
    const now = new Date();
    const missing: StateEntry[] = [];
    for (const notification of notifications) {
      if (notification.read === true && !read.has(notification.id)) {
        missing.push({ kind: "read", targetId: notification.id });
        read.add(notification.id);
      }
    }
    for (const inviteId of serverDismissedInviteIds) {
      if (!inviteDismissed.has(inviteId)) {
        missing.push({ kind: "invite_dismissed", targetId: inviteId });
        inviteDismissed.add(inviteId);
      }
    }
    if (missing.length > 0) {
      await database.transaction(async (tx) => {
        for (const { kind, targetId } of missing) {
          // Never clear `pending` for an existing local change.
          await tx
            .insert(notificationStates)
            .values({
              accountId,
              kind,
              targetId,
              pending: false,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing();
        }
      });
    }
  }

  let merged: NotificationWithRead[] = notifications
    .filter((notification) => !dismissed.has(notification.id))
    .map((notification) => ({
      ...notification,
      read: notification.read === true || read.has(notification.id),
    }));

  if (dismissedInviteIds.size > 0) {
    const invites = await cachedInvites(database);
    const inviteIdByProject = new Map(invites.map((invite) => [invite.projectId, invite.id]));
    merged = merged.filter(
      (notification) =>
        !(
          notification.type === "invite" &&
          notification.projectId &&
          dismissedInviteIds.has(inviteIdByProject.get(notification.projectId) ?? "")
        ),
    );
  }

  return { notifications: merged, dismissedInviteIds: [...dismissedInviteIds] };
}

export async function loadNotificationFeed(
  database: AppDatabase,
  client: CollaborationClient,
  options: NotificationStoreOptions = {},
): Promise<{ notifications: NotificationWithRead[]; dismissedInviteIds: string[] }> {
  const accountId = options.accountId ?? currentAccountId();
  return withNotificationLock(database, accountId, async () => {
    await migrateLegacyLocalState(database, accountId);
    const cloudStateSupported = await probeCloudSupport(database, accountId, client);
    if (cloudStateSupported) {
      await flushBestEffort(database, accountId, client);
    }
    const feed = normalizeFeed(await client.listNotifications());
    const serverDismissedInviteIds = feed.dismissedInviteIds ?? [];
    return mergeLocalState(
      database,
      accountId,
      feed.notifications,
      serverDismissedInviteIds,
      cloudStateSupported,
    );
  });
}

/** Mark notification ids read. Read state is additive and never reverts. */
export async function markNotificationsRead(
  database: AppDatabase,
  ids: string[],
  options: NotificationStoreOptions = {},
): Promise<void> {
  const accountId = options.accountId ?? currentAccountId();
  const entries = nonEmptyIds(ids)
    .filter((id) => !isInviteNotificationId(id))
    .map((targetId): StateEntry => ({ kind: "read", targetId }));
  await withNotificationLock(database, accountId, async () => {
    await migrateLegacyLocalState(database, accountId);
    await recordLocalState(database, accountId, entries);
    await flushBestEffort(database, accountId, options.client);
  });
}

/**
 * Dismiss notification ids without touching their read state. Invitation
 * identities are stored separately so suppression survives pagination and
 * notification retention; dismissal never accepts or declines the invitation.
 */
export async function dismissNotifications(
  database: AppDatabase,
  ids: string[],
  inviteId?: string | null,
  options: NotificationStoreOptions = {},
): Promise<void> {
  const accountId = options.accountId ?? currentAccountId();
  const entries: StateEntry[] = [];
  for (const id of nonEmptyIds(ids)) {
    const prefixedInviteId = inviteIdFromNotificationId(id);
    if (prefixedInviteId !== null) {
      entries.push({ kind: "invite_dismissed", targetId: prefixedInviteId });
    } else if (!isInviteNotificationId(id)) {
      entries.push({ kind: "dismissed", targetId: id });
    }
  }
  const trimmedInviteId = inviteId?.trim();
  if (trimmedInviteId && trimmedInviteId.length <= 120) {
    entries.push({ kind: "invite_dismissed", targetId: trimmedInviteId });
  }
  await withNotificationLock(database, accountId, async () => {
    await migrateLegacyLocalState(database, accountId);
    await recordLocalState(database, accountId, entries);
    await flushBestEffort(database, accountId, options.client);
  });
}
