import { ApiError } from "@/lib/api";
import type {
  CollaborationClient,
  NotificationStateUpdate,
  RemoteNotification,
} from "@/lib/server/premium-collaboration";

/**
 * In-memory premium notification service used to exercise multi-device state
 * without a live backend. Reads and dismissals are monotonic, matching the
 * real API contract.
 */
export class FakeNotificationCloud {
  notifications: RemoteNotification[] = [];
  readonly readIds = new Set<string>();
  readonly dismissedIds = new Set<string>();
  readonly dismissedInviteIds = new Set<string>();
  notificationStateCapability = true;
  failReads = false;
  failStateWrites = false;
  failStateAfterCommit = false;
  stateCalls: NotificationStateUpdate[] = [];

  seed(notification: RemoteNotification): void {
    this.notifications.push(notification);
  }

  markReadOnServer(ids: string[]): void {
    for (const id of ids) this.readIds.add(id);
  }

  dismissOnServer(ids: string[]): void {
    for (const id of ids) this.dismissedIds.add(id);
  }

  dismissInviteOnServer(inviteId: string): void {
    this.dismissedInviteIds.add(inviteId);
  }

  toClient(): CollaborationClient {
    const unsupported = async (): Promise<never> => {
      throw new Error("not used by notification tests");
    };
    return {
      capabilities: async () => ({
        collaboration: true,
        ...(this.notificationStateCapability ? { notificationState: true } : {}),
      }),
      listNotifications: async () => {
        if (this.failReads) throw new ApiError("offline", 502);
        if (!this.notificationStateCapability) {
          return { notifications: this.notifications };
        }
        return {
          notifications: this.notifications
            .filter((notification) => !this.dismissedIds.has(notification.id))
            .map((notification) => ({
              ...notification,
              read: this.readIds.has(notification.id),
            })),
          dismissedInviteIds: [...this.dismissedInviteIds],
        };
      },
      applyNotificationState: async (update) => {
        if (!this.notificationStateCapability) {
          throw new ApiError("Notification state is not supported.", 404);
        }
        this.stateCalls.push({
          readIds: [...(update.readIds ?? [])],
          dismissedIds: [...(update.dismissedIds ?? [])],
          dismissedInviteIds: [...(update.dismissedInviteIds ?? [])],
        });
        if (this.failStateWrites) throw new ApiError("offline", 502);
        for (const id of update.readIds ?? []) this.readIds.add(id);
        for (const id of update.dismissedIds ?? []) this.dismissedIds.add(id);
        for (const id of update.dismissedInviteIds ?? []) this.dismissedInviteIds.add(id);
        if (this.failStateAfterCommit) throw new ApiError("response lost", 502);
      },
      listMembers: unsupported,
      listAssignmentDirectory: unsupported,
      invite: unsupported,
      cancelInvite: unsupported,
      resendInvite: unsupported,
      changeRole: unsupported,
      removeMember: unsupported,
      transfer: unsupported,
      listInvites: unsupported,
      acceptInvite: unsupported,
      declineInvite: unsupported,
    };
  }
}

export function remoteNotification(id: string): RemoteNotification {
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
