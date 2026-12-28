"use client";

import * as React from "react";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck, Loader2, MessageSquare, UserRound } from "lucide-react";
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
import { api, errorMessage } from "@/lib/client-api";
import { formatRelative } from "@/lib/dates";
import { planNotificationRoute } from "@/lib/notification-navigation";
import { useSharedProjects } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import { cn } from "@/lib/utils";

interface Notification {
  id: string;
  type: string;
  actorName: string | null;
  projectId: string | null;
  projectName: string | null;
  entityType: string | null;
  entityId: string | null;
  commentId: string | null;
  createdAt: string;
  read: boolean;
}

function notificationCopy(notification: Notification): string {
  switch (notification.type) {
    case "comment":
      return `${notification.actorName ?? "Someone"} commented on your ${notification.entityType === "task" ? "task" : "space"} in ${notification.projectName ?? "a shared project"}`;
    case "reply":
      return `${notification.actorName ?? "Someone"} replied to your comment in ${notification.projectName ?? "a shared project"}`;
    case "invite":
      return `${notification.actorName ?? "Someone"} invited you to ${notification.projectName ?? "a project"}`;
    case "role_changed":
      return `Your role in ${notification.projectName ?? "a shared project"} changed`;
    case "removed":
      return `You were removed from ${notification.projectName ?? "a shared project"}`;
    case "owner_transferred":
      return `${notification.projectName ?? "A shared project"} changed ownership`;
    default:
      return "Something happened in a shared project";
  }
}

function notificationIcon(notification: Notification) {
  switch (notification.type) {
    case "comment":
    case "reply":
      return <MessageSquare className="size-3.5 shrink-0 text-primary" />;
    case "invite":
      return <Bell className="size-3.5 shrink-0 text-primary" />;
    default:
      return <UserRound className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

/**
 * In-app notification centre: a bell in the sidebar with an unread badge.
 * Notifications are fetched through the loopback proxy (premium API) and
 * refreshed on every sync cycle; read state is device-local.
 */
export function NotificationCenter({ collapsed }: { collapsed: boolean }) {
  const navigate = useNavigate();
  const { enabled, sharedProjectIds, invites, refresh } = useSharedProjects();
  const [notifications, setNotifications] = React.useState<Notification[]>([]);
  const [unread, setUnread] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [invitePrompt, setInvitePrompt] = React.useState<{
    inviteId: string;
    projectId: string;
    projectName: string;
    inviterName: string;
  } | null>(null);
  const [promptBusy, setPromptBusy] = React.useState(false);

  const load = React.useCallback(() => {
    if (!enabled) return;
    api<{ notifications: Notification[] }>("/api/notifications")
      .then((result) => {
        setNotifications(result.notifications);
        setUnread(result.notifications.filter((notification) => !notification.read).length);
      })
      .catch(() => {
        setNotifications([]);
        setUnread(0);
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

  async function openNotification(notification: Notification) {
    // Navigation proceeds immediately: leave the menu behind so the
    // destination is immediately visible and interactive.
    setOpen(false);
    try {
      await api(`/api/notifications/${notification.id}/read`, { method: "POST" });
    } catch {
      // Read state is best-effort; navigation still proceeds.
    }
    setNotifications((current) =>
      current.map((entry) => (entry.id === notification.id ? { ...entry, read: true } : entry)),
    );
    setUnread((value) => Math.max(0, value - 1));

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
    // Targets that have not finished synchronising (or were deleted/revoked)
    // fall back through the ladder instead of landing on "Space not found".
    const isSpaceComment =
      (notification.type === "comment" || notification.type === "reply") &&
      notification.entityId != null;
    let spaceAvailable = false;
    let boardId: string | null = null;
    let taskId: string | null = null;

    if (isSpaceComment) {
      if (notification.entityType === "task") {
        try {
          const result = await api<{ boardId: string }>(
            `/api/tasks/${notification.entityId}/board`,
          );
          boardId = result.boardId;
          taskId = notification.entityId;
          spaceAvailable = true;
        } catch {
          // The task is not in the local workspace (yet, or anymore).
        }
      } else if (notification.entityType === "whiteboard" || notification.entityType === "note") {
        boardId = notification.entityId;
        try {
          await api(`/api/boards/${notification.entityId}`);
          spaceAvailable = true;
        } catch {
          // The space is not in the local workspace (yet, or anymore).
        }
      }
    }

    let projectAvailable = false;
    if (notification.projectId) {
      try {
        await api(`/api/projects/${notification.projectId}`);
        projectAvailable = true;
      } catch {
        // The project is not in the local workspace (yet, or anymore).
      }
    }

    const route = planNotificationRoute({
      hasSpaceTarget: isSpaceComment,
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
      await api("/api/notifications/read-all", { method: "POST" });
      setNotifications((current) => current.map((entry) => ({ ...entry, read: true })));
      setUnread(0);
    } catch (error) {
      // Local-only failure mode: nothing to surface beyond the console.
      void errorMessage(error);
    } finally {
      setBusy(false);
    }
  }

  async function respondToInvite(action: "accept" | "decline") {
    if (!invitePrompt) return;
    setPromptBusy(true);
    try {
      await api(`/api/invites/${invitePrompt.inviteId}/${action}`, { method: "POST" });
      if (action === "accept") {
        // Same post-accept refresh as the banner: the sidebar shows the
        // project as synchronising immediately.
        refresh();
        toast.success("Invitation accepted — syncing project…", {
          description: "The shared project will appear once it finishes downloading.",
        });
      }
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

  if (!enabled) return null;

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size={collapsed ? "icon" : "sm"}
            className={cn("relative", collapsed ? "size-9" : "justify-start gap-2 px-2")}
            aria-label={unread > 0 ? `Notifications (${unread} unread)` : "Notifications"}
            title={collapsed ? `Notifications (${unread} unread)` : undefined}
          >
            <Bell className="size-3.5" />
            {unread > 0 && (
              <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[9px] font-semibold text-primary-foreground">
                {unread > 9 ? "9+" : unread}
              </span>
            )}
            {!collapsed && <span className="text-[12px]">Notifications</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={collapsed ? "right" : "top"}
          align={collapsed ? "end" : "start"}
          className="w-[320px]"
        >
          <div className="flex items-center justify-between px-2 py-1.5">
            <DropdownMenuLabel className="px-0 py-0 text-[12px]">Notifications</DropdownMenuLabel>
            {notifications.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                disabled={busy}
                onClick={() => void markAllRead()}
              >
                <CheckCheck className="size-3.5" />
                Mark all read
              </Button>
            )}
          </div>
          <DropdownMenuSeparator />
          <div className="scrollbar-thin max-h-80 overflow-y-auto py-1">
            {notifications.length === 0 ? (
              <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">
                No notifications yet.
              </p>
            ) : (
              notifications.map((notification) => (
                <button
                  key={notification.id}
                  type="button"
                  onClick={() => void openNotification(notification)}
                  className={cn(
                    "flex w-full items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/60",
                    !notification.read && "bg-primary/5",
                  )}
                >
                  <span className="mt-0.5">{notificationIcon(notification)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] leading-snug">
                      {notificationCopy(notification)}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      {formatRelative(notification.createdAt)}
                    </span>
                  </span>
                  {!notification.read && (
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                  )}
                </button>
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
              {invitePrompt?.inviterName ?? "Someone"} invited you to join{" "}
              {invitePrompt?.projectName ?? "a project"}. Accepting downloads the project to this
              workspace.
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
