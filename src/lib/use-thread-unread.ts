import * as React from "react";

import { api } from "@/lib/client-api";
import { coalesceLatest } from "@/lib/coalesce-latest";
import { findThreadRootId } from "@/lib/comment-threads";
import type { NotificationRow } from "@/lib/notification-list";
import type { Comment } from "@/lib/types";
import { useCollaborationEnabled } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

export const NOTIFICATION_FEED_CHANGED_EVENT = "masar:notifications-changed";

export interface NotificationFeedChangeDetail {
  source: "thread" | "center";
  readIds?: string[];
}

export function notifyNotificationFeedChanged(detail: NotificationFeedChangeDetail): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(NOTIFICATION_FEED_CHANGED_EVENT, { detail }));
  }
}

/**
 * Notification-backed unread thread indicators. There is no separate
 * per-user thread read model: a thread shows as unread while the current user
 * has unread `reply` notifications whose comment belongs to that thread.
 * Opening the thread marks only those notifications read through the existing
 * synced notification-state mechanism.
 */
export function useThreadUnreadNotifications(comments: ReadonlyArray<Comment> | null): {
  unreadRootIds: ReadonlySet<string>;
  markThreadRead: (rootId: string) => void;
} {
  const [notifications, setNotifications] = React.useState<NotificationRow[]>([]);
  const collaborationEnabled = useCollaborationEnabled();
  const enabled =
    typeof window !== "undefined" &&
    Boolean(window.masarDesktop?.initialAuthenticated) &&
    collaborationEnabled;

  const load = React.useCallback(
    () =>
      coalesceLatest("thread-unread-notifications", async () => {
        try {
          const result = await api<{ notifications?: NotificationRow[] }>("/api/notifications");
          setNotifications(Array.isArray(result?.notifications) ? result.notifications : []);
        } catch {
          // Local/free workspaces and offline sessions simply have no unread
          // notification state; comments remain fully usable.
          setNotifications([]);
        }
      }),
    [],
  );

  React.useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  useOnSyncComplete(() => {
    if (enabled) void load();
  });

  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!enabled || !bridge?.onNotification) return;
    return bridge.onNotification(() => void load());
  }, [enabled, load]);

  React.useEffect(() => {
    if (!enabled) return;
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<NotificationFeedChangeDetail>).detail;
      if (detail?.source === "thread") return;
      if (detail?.readIds && detail.readIds.length > 0) {
        const changed = new Set(detail.readIds);
        setNotifications((current) =>
          current.map((notification) =>
            changed.has(notification.id) ? { ...notification, read: true } : notification,
          ),
        );
        return;
      }
      void load();
    };
    window.addEventListener(NOTIFICATION_FEED_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(NOTIFICATION_FEED_CHANGED_EVENT, onChange);
  }, [enabled, load]);

  const unreadRootIds = React.useMemo(() => {
    const roots = new Set<string>();
    if (!comments) return roots;
    for (const notification of notifications) {
      if (notification.type !== "reply" || notification.read || !notification.commentId) continue;
      const rootId = findThreadRootId(comments, notification.commentId);
      if (rootId) roots.add(rootId);
    }
    return roots;
  }, [comments, notifications]);

  const markThreadRead = React.useCallback(
    (rootId: string) => {
      if (!enabled || !comments) return;
      const ids = notifications
        .filter(
          (notification) =>
            notification.type === "reply" &&
            !notification.read &&
            !notification.synthetic &&
            notification.commentId !== null &&
            findThreadRootId(comments, notification.commentId) === rootId,
        )
        .map((notification) => notification.id);
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      setNotifications((current) =>
        current.map((notification) =>
          idSet.has(notification.id) ? { ...notification, read: true } : notification,
        ),
      );
      notifyNotificationFeedChanged({ source: "thread", readIds: ids });
      void api("/api/notifications/read-all", {
        method: "POST",
        body: JSON.stringify({ ids }),
      }).catch(() => {
        // Read state is best-effort locally; the synced overlay retries on
        // the next notification refresh when available.
      });
    },
    [comments, enabled, notifications],
  );

  return { unreadRootIds, markThreadRead };
}
