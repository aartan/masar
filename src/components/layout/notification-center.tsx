"use client";

import * as React from "react";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck, Loader2, MessageSquare, Trash2, UserRound, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { api, errorMessage } from "@/lib/client-api";
import { coalesceLatest } from "@/lib/coalesce-latest";
import { formatRelative } from "@/lib/dates";
import {
  composeVisibleNotifications,
  groupNotificationsByDay,
  type NotificationRow,
} from "@/lib/notification-list";
import { planNotificationRoute } from "@/lib/notification-navigation";
import { resolveWithRetry } from "@/lib/resolve-with-retry";
import { refreshMembershipForNotification } from "@/lib/use-membership-refresh";
import {
  NOTIFICATION_FEED_CHANGED_EVENT,
  notifyNotificationFeedChanged,
  type NotificationFeedChangeDetail,
} from "@/lib/use-thread-unread";
import { useSharedProjects } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import { cn } from "@/lib/utils";

function notificationCopy(notification: NotificationRow): string {
  switch (notification.type) {
    case "comment": {
      const target = notification.entityType === "task" ? "task" : "space";
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      const preview = notification.commentPreview ? `: “${notification.commentPreview}”` : "";
      return `${notification.actorName ?? "Someone"} commented on your ${target}${board} in ${project}${preview}`;
    }
    case "reply": {
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      const preview = notification.commentPreview ? `: “${notification.commentPreview}”` : "";
      return `${notification.actorName ?? "Someone"} replied in a thread you’re part of${board} in ${project}${preview}`;
    }
    case "task_assignee_assigned": {
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      return `${notification.actorName ?? "Someone"} assigned you to a task${board} in ${project}`;
    }
    case "task_assignee_removed": {
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      return `${notification.actorName ?? "Someone"} removed you as an assignee from a task${board} in ${project}`;
    }
    case "task_owner_assigned": {
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      return `${notification.actorName ?? "Someone"} assigned you as the owner of a task${board} in ${project}`;
    }
    case "task_owner_removed": {
      const board = notification.boardName ? ` in “${notification.boardName}”` : "";
      const project = notification.projectName ?? "a shared project";
      return `${notification.actorName ?? "Someone"} removed you as the owner of a task${board} in ${project}`;
    }
    case "invite":
      return `${notification.actorName ?? "Someone"} invited you to collaborate on the ${notification.projectName ?? "a project"} project`;
    case "role_changed":
      return `Your role in ${notification.projectName ?? "a shared project"} changed`;
    case "removed":
      return `You were removed from ${notification.projectName ?? "a shared project"}`;
    case "left":
      return `You left ${notification.projectName ?? "a shared project"}`;
    case "owner_transferred":
      return `${notification.projectName ?? "A shared project"} changed ownership`;
    default:
      return "Something happened in a shared project";
  }
}

function notificationIcon(notification: NotificationRow) {
  switch (notification.type) {
    case "comment":
    case "reply":
      return <MessageSquare className="size-4 shrink-0 text-primary" />;
    case "invite":
      return <Bell className="size-4 shrink-0 text-primary" />;
    default:
      return <UserRound className="size-4 shrink-0 text-muted-foreground" />;
  }
}

/**
 * In-app notification centre: a bell in the sidebar with an unread badge.
 * Notifications are fetched through the loopback proxy (premium API) and
 * refreshed on every sync cycle; read and dismissed state are device-local
 * and independent of each other.
 */
export function NotificationCenter({ collapsed }: { collapsed: boolean }) {
  const navigate = useNavigate();
  const { enabled, sharedProjectIds, invites, refresh } = useSharedProjects();
  const [notifications, setNotifications] = React.useState<NotificationRow[]>([]);
  const [dismissedInviteIds, setDismissedInviteIds] = React.useState<Set<string>>(new Set());
  const [unread, setUnread] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [dismissingId, setDismissingId] = React.useState<string | null>(null);
  const [dismissAllOpen, setDismissAllOpen] = React.useState(false);
  const [invitePrompt, setInvitePrompt] = React.useState<{
    inviteId: string;
    projectId: string;
    projectName: string;
    inviterName: string;
  } | null>(null);
  const [promptBusy, setPromptBusy] = React.useState(false);
  const notificationsRef = React.useRef(notifications);
  React.useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);

  // Event-driven refreshes can overlap (SSE broadcast + sync completion
  // arrive within milliseconds of each other). Coalesce them into one
  // in-flight request; triggers that arrive during a fetch schedule exactly
  // one trailing pass, so the final state always reflects the latest event
  // without parallel requests. The registry keeps the latest callback, so a
  // trailing rerun uses the freshest closure.
  const load = React.useCallback(() => {
    if (!enabled) return;
    return coalesceLatest("notifications", async () => {
      try {
        const result = await api<{
          notifications: NotificationRow[];
          dismissedInviteIds?: string[];
        }>("/api/notifications");
        setNotifications(result.notifications);
        setDismissedInviteIds(new Set(result.dismissedInviteIds ?? []));
        setUnread(result.notifications.filter((notification) => !notification.read).length);
        // Membership-affecting notifications are the durable record of a
        // permission change (SSE has no replay): refresh the affected
        // project's membership cache once per notification.
        for (const notification of result.notifications) {
          if (
            (notification.type === "role_changed" ||
              notification.type === "removed" ||
              notification.type === "left" ||
              notification.type === "owner_transferred") &&
            notification.projectId
          ) {
            refreshMembershipForNotification(notification.id, notification.projectId);
          }
        }
      } catch {
        setNotifications([]);
        setUnread(0);
      }
    });
  }, [enabled]);

  React.useEffect(() => {
    load();
  }, [load]);

  useOnSyncComplete(load);

  // Real-time events from the premium API (via the Electron main process).
  // Older bridges (and e2e mocks) may not expose the listener yet.
  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!bridge?.onNotification) return;
    return bridge.onNotification(() => load());
  }, [load]);

  // Thread views mark only their related reply notifications read through the
  // synced notification-state API. Mirror that optimistic change here so the
  // bell badge stays consistent without another round-trip.
  React.useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<NotificationFeedChangeDetail>).detail;
      if (detail?.source === "center") return;
      if (detail?.readIds && detail.readIds.length > 0) {
        const changed = new Set(detail.readIds);
        const unreadChanged = notificationsRef.current.filter(
          (notification) => changed.has(notification.id) && !notification.read,
        ).length;
        if (unreadChanged > 0) setUnread((value) => Math.max(0, value - unreadChanged));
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
  }, [load]);

  // Informational notifications carry no destination: the recipient is not a
  // member anymore (removed), or the event concerns membership/ownership
  // itself. Clicking marks them read — never navigate, never resolve a
  // project, never show an "unavailable" warning.
  const INFORMATIONAL_TYPES = new Set(["removed", "left", "role_changed", "owner_transferred"]);

  async function openNotification(notification: NotificationRow) {
    // Navigation proceeds immediately: leave the menu behind so the
    // destination is immediately visible and interactive.
    setOpen(false);
    if (notification.synthetic) {
      // Synthesized invitation rows never live in the remote read set or the
      // remote unread count: they resolve by accepting, declining or
      // dismissing. Still open the invitation prompt below.
      const invite = invites.find((entry) => entry.projectId === notification.projectId);
      if (invite) {
        setInvitePrompt({
          inviteId: invite.id,
          projectId: invite.projectId,
          projectName: invite.projectName,
          inviterName: invite.inviterName,
        });
      }
      return;
    }
    try {
      await api(`/api/notifications/${notification.id}/read`, { method: "POST" });
    } catch {
      // Read state is best-effort; navigation still proceeds.
    }
    setNotifications((current) =>
      current.map((entry) => (entry.id === notification.id ? { ...entry, read: true } : entry)),
    );
    setUnread((value) => Math.max(0, value - 1));
    notifyNotificationFeedChanged({ source: "center", readIds: [notification.id] });

    if (INFORMATIONAL_TYPES.has(notification.type)) {
      return;
    }

    // Invitations never navigate: both entry points drive the same accept
    // workflow. The premium notification carries the project id (not the
    // invite id), so match it against the shared invitation list.
    if (notification.type === "invite" && notification.projectId) {
      const invite = invites.find((entry) => entry.projectId === notification.projectId);
      if (invite) {
        setInvitePrompt({
          inviteId: invite.id,
          projectId: invite.projectId,
          projectName: invite.projectName,
          inviterName: invite.inviterName,
        });
        return;
      }
    }

    // Resolve the target in the recipient's own workspace before navigating.
    // The realtime notification broadcast can arrive before the mirror's next
    // sync cycle applies the content, so resolution retries briefly against
    // the local API (bounded, client-side only). Targets that still fail to
    // resolve — never synchronised, deleted, or revoked — fall back through
    // the ladder instead of landing on "Space not found".
    const isSpaceComment =
      (notification.type === "comment" || notification.type === "reply") &&
      notification.entityId != null;
    const isTaskAssignment =
      notification.type === "task_assignee_assigned" ||
      notification.type === "task_assignee_removed" ||
      notification.type === "task_owner_assigned" ||
      notification.type === "task_owner_removed";
    const isSpaceTarget = isSpaceComment || (isTaskAssignment && notification.entityId != null);
    let spaceAvailable = false;
    let boardId: string | null = null;
    let taskId: string | null = null;

    const [taskBoard, spaceExists, projectExists] = await Promise.all([
      notification.entityType === "task"
        ? resolveWithRetry(() =>
            api<{ boardId: string }>(`/api/tasks/${notification.entityId}/board`),
          )
        : Promise.resolve(null),
      notification.entityType === "whiteboard" || notification.entityType === "note"
        ? resolveWithRetry(() => api(`/api/boards/${notification.entityId}`))
        : Promise.resolve(null),
      notification.projectId
        ? resolveWithRetry(() => api(`/api/projects/${notification.projectId}`))
        : Promise.resolve(null),
    ]);

    if (isSpaceTarget) {
      if (notification.entityType === "task" && taskBoard) {
        boardId = taskBoard.boardId;
        taskId = notification.entityId;
        spaceAvailable = true;
      } else if (
        isSpaceComment &&
        (notification.entityType === "whiteboard" || notification.entityType === "note") &&
        spaceExists
      ) {
        boardId = notification.entityId;
        spaceAvailable = true;
      }
    }

    const projectAvailable = projectExists != null;

    const route = planNotificationRoute({
      hasSpaceTarget: isSpaceTarget,
      spaceAvailable,
      boardId,
      taskId,
      commentId: isSpaceComment ? notification.commentId : null,
      projectId: notification.projectId,
      projectAvailable,
      projectMember: notification.projectId != null && sharedProjectIds.has(notification.projectId),
    });

    if (route.kind === "space") {
      const params = new URLSearchParams();
      if (route.taskId) params.set("task", route.taskId);
      if (route.commentId) params.set("comment", route.commentId);
      const query = params.size > 0 ? `?${params.toString()}` : "";
      navigate(`/boards/${route.boardId}${query}`);
      return;
    }
    if (route.kind === "project") {
      navigate(`/projects/${route.projectId}`);
      return;
    }
    if (route.reason === "syncing") {
      toast.info("This project is still synchronising", {
        description: "The content will be reachable once it finishes downloading.",
      });
    } else {
      toast.info("This content is no longer available", {
        description: "It may have been deleted or your access may have changed.",
      });
    }
  }

  async function markAllRead() {
    setBusy(true);
    try {
      await api("/api/notifications/read-all", {
        method: "POST",
        body: JSON.stringify({ ids: notifications.map((notification) => notification.id) }),
      });
      setNotifications((current) => current.map((entry) => ({ ...entry, read: true })));
      setUnread(0);
      notifyNotificationFeedChanged({
        source: "center",
        readIds: notifications.map((notification) => notification.id),
      });
    } catch (error) {
      // Local-only failure mode: nothing to surface beyond the console.
      void errorMessage(error);
    } finally {
      setBusy(false);
    }
  }

  async function dismissNotification(notification: NotificationRow) {
    setDismissingId(notification.id);
    try {
      // Dismissing an invitation notification must never accept or decline the
      // invitation: the invite stays pending and only the notification row is
      // suppressed. The invite id is dismissed alongside the notification id so
      // the suppression survives both representations (remote row + local
      // synthesis) and every refetch.
      const invite =
        notification.type === "invite"
          ? (notification.inviteId ??
            invites.find((entry) => entry.projectId === notification.projectId)?.id)
          : undefined;
      await api(`/api/notifications/${notification.id}/dismiss`, {
        method: "POST",
        body: JSON.stringify(invite ? { inviteId: invite } : {}),
      });
      if (invite) {
        setDismissedInviteIds((current) => new Set(current).add(invite));
      }
      setNotifications((current) => current.filter((entry) => entry.id !== notification.id));
      // Dismissal is independent of read state, but a dismissed notification
      // is no longer visible: the unread badge reflects the visible list.
      // Synthesized rows never counted toward the remote `unread` value.
      if (!notification.read && !notification.synthetic) {
        setUnread((value) => Math.max(0, value - 1));
      }
      notifyNotificationFeedChanged({ source: "center" });
    } catch (error) {
      toast.error("Could not dismiss the notification", {
        description: errorMessage(error),
      });
    } finally {
      setDismissingId(null);
    }
  }

  async function dismissAllRead() {
    // Invitation rows resolve by accepting or declining — never by bulk
    // dismissal.
    const readIds = notifications
      .filter((notification) => notification.read && notification.type !== "invite")
      .map((entry) => entry.id);
    if (readIds.length === 0) return;
    setBusy(true);
    try {
      await api("/api/notifications/dismiss-read", {
        method: "POST",
        body: JSON.stringify({ ids: readIds }),
      });
      setNotifications((current) => current.filter((entry) => !entry.read));
      setDismissAllOpen(false);
    } catch (error) {
      toast.error("Could not dismiss the read notifications", {
        description: errorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  }

  async function respondToInvite(action: "accept" | "decline") {
    if (!invitePrompt) return;
    setPromptBusy(true);
    try {
      await api(`/api/invites/${invitePrompt.inviteId}/${action}`, { method: "POST" });
      // Both outcomes consume the invitation: refresh the shared store so the
      // synthesized invite row (and any cached invite) disappears everywhere.
      if (action === "accept") {
        toast.success("Invitation accepted — syncing project…", {
          description: "The shared project will appear once it finishes downloading.",
        });
      }
      refresh();
      setNotifications((current) =>
        current.filter(
          (notification) =>
            !(notification.type === "invite" && notification.projectId === invitePrompt.projectId),
        ),
      );
      setInvitePrompt(null);
    } catch (error) {
      toast.error(`Could not ${action} the invitation`, {
        description: errorMessage(error),
      });
    } finally {
      setPromptBusy(false);
    }
  }

  // Pending invitations are notifications too: the premium list is capped
  // (100 rows), so an invitation without a matching remote row still appears
  // in the centre. Dismissed invitations stay hidden — dismissing the
  // notification never accepts or declines the invite, and new invitations
  // (new invite ids) still appear.
  const visibleNotifications = React.useMemo(
    () => composeVisibleNotifications(notifications, invites, dismissedInviteIds),
    [notifications, invites, dismissedInviteIds],
  );

  const effectiveUnread = unread + visibleNotifications.filter((entry) => entry.synthetic).length;

  const groups = React.useMemo(
    () => groupNotificationsByDay(visibleNotifications),
    [visibleNotifications],
  );

  // Visibility is the synchronous startup authentication state from the
  // desktop bridge, so the bell renders with the sidebar's first frame —
  // never gated on async collaboration status. Notification fetching stays
  // gated on `enabled` inside `load`.
  if (!window.masarDesktop?.initialAuthenticated) return null;

  const readCount = visibleNotifications.filter(
    (notification) => notification.read && notification.type !== "invite",
  ).length;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              "relative flex w-full items-center gap-2 rounded-lg text-left transition-colors hover:bg-sidebar-accent/60",
              collapsed ? "justify-center px-0 py-2" : "px-2 py-1.5",
            )}
            aria-label={
              effectiveUnread > 0 ? `Notifications (${effectiveUnread} unread)` : "Notifications"
            }
            title={collapsed ? `Notifications (${effectiveUnread} unread)` : undefined}
          >
            <span
              className={cn(
                "grid shrink-0 place-items-center rounded-full bg-primary/10 text-primary",
                collapsed ? "size-9" : "size-7",
              )}
            >
              <Bell className="size-3.5" />
            </span>
            {!collapsed && (
              <span className="min-w-0 flex-1 truncate text-xs font-medium">Notifications</span>
            )}
            {!collapsed && effectiveUnread > 0 && (
              <span className="rounded-full bg-primary px-1.5 py-px text-2xs font-semibold text-primary-foreground tabular-nums">
                {effectiveUnread > 9 ? "9+" : effectiveUnread}
              </span>
            )}
            {collapsed && effectiveUnread > 0 && (
              <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={collapsed ? "right" : "top"}
          align={collapsed ? "end" : "start"}
          collisionPadding={8}
          className="w-[380px] max-w-[calc(100vw-1rem)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-2">
            <DropdownMenuLabel className="px-0 py-0 text-body">Notifications</DropdownMenuLabel>
            {/* -mr-2 compensates the trailing button's internal padding so its
                content aligns with the header's 12px inset (2.3). */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1 -mr-2">
              {effectiveUnread > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={busy}
                  onClick={() => void markAllRead()}
                >
                  <CheckCheck className="size-3.5" />
                  Mark all read
                </Button>
              )}
              {readCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={busy}
                  onClick={() => setDismissAllOpen(true)}
                >
                  <Trash2 className="size-3.5" />
                  Dismiss read
                </Button>
              )}
            </div>
          </div>
          <DropdownMenuSeparator />
          <div className="scrollbar-thin max-h-96 overflow-y-auto pb-1">
            {visibleNotifications.length === 0 ? (
              <p className="px-3 py-8 text-center text-body text-muted-foreground">
                No notifications yet.
              </p>
            ) : (
              groups.map(([label, entries]) => (
                <div key={label}>
                  <p className="px-3 pt-2.5 pb-1 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {label}
                  </p>
                  {entries.map((notification) => (
                    <div
                      key={notification.id}
                      className={cn(
                        "group/item relative flex items-start transition-colors hover:bg-accent/60",
                        !notification.read && "bg-primary/5",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void openNotification(notification)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 px-3 py-2.5 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <span className="mt-0.5">{notificationIcon(notification)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-body leading-snug">
                            {notificationCopy(notification)}
                          </span>
                          <span className="mt-0.5 block text-2xs text-muted-foreground">
                            {formatRelative(notification.createdAt)}
                          </span>
                        </span>
                        {!notification.read && (
                          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label="Dismiss notification"
                        disabled={dismissingId === notification.id}
                        onClick={() => void dismissNotification(notification)}
                        className="mt-2.5 mr-2 grid size-6 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/item:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        {dismissingId === notification.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <X className="size-3.5" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
          {busy && (
            <div className="flex items-center justify-center py-1.5">
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={dismissAllOpen}
        onOpenChange={setDismissAllOpen}
        title="Dismiss all read notifications?"
        description="This removes every notification you have already read from the list. It never affects other project members."
        confirmLabel="Dismiss read"
        onConfirm={() => void dismissAllRead()}
      />
      <Dialog
        open={invitePrompt !== null}
        onOpenChange={(next) => {
          if (!next) setInvitePrompt(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Project invitation</DialogTitle>
            <DialogDescription>
              {invitePrompt?.inviterName ?? "Someone"} invited you to collaborate on the{" "}
              {invitePrompt?.projectName ?? "a project"} project. Accepting downloads the project to
              this workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              disabled={promptBusy}
              onClick={() => void respondToInvite("decline")}
            >
              Decline
            </Button>
            <Button disabled={promptBusy} onClick={() => void respondToInvite("accept")}>
              {promptBusy && (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
              )}
              Accept
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
