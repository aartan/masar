import { dayGroupLabel } from "@/lib/dates";
import { inviteNotificationId } from "@/lib/notification-ids";

/** The invitation fields visible-list composition needs. */
export interface InviteSummary {
  id: string;
  projectId: string;
  projectName: string;
  inviterName: string;
}

export interface NotificationRow {
  id: string;
  type: string;
  actorName: string | null;
  projectId: string | null;
  projectName: string | null;
  entityType: string | null;
  entityId: string | null;
  commentId: string | null;
  /** Board containing the comment's target (null when unknown/deleted). */
  boardName: string | null;
  /** Single-lined comment body preview (null when unknown/deleted). */
  commentPreview: string | null;
  /** Invitation id for invite rows (synthesised or resolved locally). */
  inviteId?: string | null;
  createdAt: string;
  read: boolean;
  /** Synthesised from the local invitation cache (not a remote row). */
  synthetic?: boolean;
}

/**
 * The visible notification list: remote rows plus a synthesized row for each
 * pending invitation the premium list (capped) no longer covers. Remote
 * invite rows suppress the synthesis for their project; dismissed invitations
 * stay hidden — dismissing the notification never accepts or declines the
 * invite — and new invitations (new invite ids) still appear.
 */
export function composeVisibleNotifications(
  remote: NotificationRow[],
  invites: InviteSummary[],
  dismissedInviteIds: ReadonlySet<string>,
): NotificationRow[] {
  const covered = new Set(
    remote
      .filter((notification) => notification.type === "invite" && notification.projectId)
      .map((notification) => notification.projectId),
  );
  const synthesizedInvites = invites.filter(
    (invite) => !covered.has(invite.projectId) && !dismissedInviteIds.has(invite.id),
  );
  return [
    ...synthesizedInvites.map((invite) => ({
      id: inviteNotificationId(invite.id),
      type: "invite",
      actorName: invite.inviterName,
      projectId: invite.projectId,
      projectName: invite.projectName,
      entityType: null,
      entityId: null,
      commentId: null,
      boardName: null,
      commentPreview: null,
      inviteId: invite.id,
      createdAt: new Date().toISOString(),
      read: false,
      synthetic: true,
    })),
    ...remote,
  ];
}

/** Rows grouped by day label, insertion order preserved within each day. */
export function groupNotificationsByDay(
  rows: NotificationRow[],
): Array<[string, NotificationRow[]]> {
  const byLabel = new Map<string, NotificationRow[]>();
  for (const row of rows) {
    const label = dayGroupLabel(row.createdAt);
    const entries = byLabel.get(label) ?? [];
    entries.push(row);
    byLabel.set(label, entries);
  }
  return [...byLabel.entries()];
}
