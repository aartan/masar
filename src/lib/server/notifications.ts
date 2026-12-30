import { inArray } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { workspaceMeta } from "@/db/schema";
import {
  inviteIdFromNotificationId,
  inviteNotificationId,
  isInviteNotificationId,
} from "@/lib/notification-ids";
import { cachedInvites } from "@/lib/server/collaboration";
import type { RemoteNotification } from "@/lib/server/premium-collaboration";

/**
 * Device-local notification state: which remote notification ids the user
 * has read and dismissed. Read and dismissed are independent dimensions —
 * dismissing unread mail is not the same as reading it. Generation,
 * delivery, deduplication and recipient scoping stay in the premium service;
 * this module only persists and merges the device-local view of the list.
 */

export interface NotificationWithRead extends RemoteNotification {
  read: boolean;
}

const NOTIFICATIONS_READ_KEY = "notifications:read";
const NOTIFICATIONS_DISMISSED_KEY = "notifications:dismissed";

async function localState(
  database: AppDatabase,
): Promise<{ read: Set<string>; dismissed: Set<string> }> {
  const rows = await database
    .select({ key: workspaceMeta.key, value: workspaceMeta.value })
    .from(workspaceMeta)
    .where(inArray(workspaceMeta.key, [NOTIFICATIONS_READ_KEY, NOTIFICATIONS_DISMISSED_KEY]));
  const valueOf = (key: string) => {
    const row = rows.find((entry) => entry.key === key);
    try {
      return new Set<string>(row ? (JSON.parse(row.value) as string[]) : []);
    } catch {
      return new Set<string>();
    }
  };
  return { read: valueOf(NOTIFICATIONS_READ_KEY), dismissed: valueOf(NOTIFICATIONS_DISMISSED_KEY) };
}

async function persist(database: AppDatabase, key: string, ids: string[]): Promise<void> {
  await database
    .insert(workspaceMeta)
    .values({ key, value: JSON.stringify(ids) })
    .onConflictDoUpdate({
      target: workspaceMeta.key,
      set: { value: JSON.stringify(ids) },
    });
}

/**
 * The remote list merged with the device-local read and dismissed state:
 * dismissed notifications are hidden, the rest carry their read flag. Ids
 * that left the remote window (notifications never re-enter the list) are
 * pruned so the local arrays cannot grow without bound — except invitation
 * dismissals, which are keyed by the invitation's own identity and must
 * survive window churn, restarts and sync cycles. Belt and braces: a
 * dismissed invitation must not resurface as a remote invite row either.
 */
export async function listWithLocalState(
  database: AppDatabase,
  notifications: RemoteNotification[],
): Promise<{ notifications: NotificationWithRead[]; dismissedInviteIds: string[] }> {
  const { read, dismissed } = await localState(database);
  const currentIds = new Set(notifications.map((notification) => notification.id));
  const prunedRead = [...read].filter((id) => currentIds.has(id));
  const prunedDismissed = [...dismissed].filter(
    (id) => isInviteNotificationId(id) || currentIds.has(id),
  );
  if (prunedRead.length !== read.size) {
    await persist(database, NOTIFICATIONS_READ_KEY, prunedRead);
  }
  if (prunedDismissed.length !== dismissed.size) {
    await persist(database, NOTIFICATIONS_DISMISSED_KEY, prunedDismissed);
  }
  const dismissedIds = new Set(prunedDismissed);
  const dismissedInviteIds: string[] = [];
  for (const id of prunedDismissed) {
    const inviteId = inviteIdFromNotificationId(id);
    if (inviteId !== null) dismissedInviteIds.push(inviteId);
  }
  const dismissedInviteIdSet = new Set(dismissedInviteIds);
  let merged: NotificationWithRead[] = notifications
    .filter((notification) => !dismissedIds.has(notification.id))
    .map((notification) => ({ ...notification, read: read.has(notification.id) }));
  if (dismissedInviteIdSet.size > 0) {
    const invites = await cachedInvites(database);
    const inviteIdByProject = new Map(invites.map((invite) => [invite.projectId, invite.id]));
    merged = merged.filter(
      (notification) =>
        !(
          notification.type === "invite" &&
          notification.projectId &&
          dismissedInviteIdSet.has(inviteIdByProject.get(notification.projectId) ?? "")
        ),
    );
  }
  return { notifications: merged, dismissedInviteIds };
}

/** Mark notification ids read. Read state is additive: ids stay read. */
export async function markNotificationsRead(database: AppDatabase, ids: string[]): Promise<void> {
  const { read } = await localState(database);
  for (const id of ids) read.add(id);
  await persist(database, NOTIFICATIONS_READ_KEY, [...read]);
}

/**
 * Dismiss notification ids without touching their read state. When an
 * invitation notification is dismissed, its invitation identity is dismissed
 * alongside (`invite:<inviteId>`) so the synthesized row stays suppressed
 * without accepting or declining the invitation.
 */
export async function dismissNotifications(
  database: AppDatabase,
  ids: string[],
  inviteId?: string | null,
): Promise<void> {
  const { dismissed } = await localState(database);
  for (const id of ids) dismissed.add(id);
  if (inviteId) dismissed.add(inviteNotificationId(inviteId));
  await persist(database, NOTIFICATIONS_DISMISSED_KEY, [...dismissed]);
}
