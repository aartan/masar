export type NotificationRoute =
  | { kind: "space"; boardId: string; taskId?: string; commentId?: string }
  | { kind: "project"; projectId: string }
  | { kind: "none"; reason: "syncing" | "unavailable" | "unknown" };

export interface NotificationNavigationInput {
  /** The notification targets a space (comment or task assignment/removal). */
  hasSpaceTarget: boolean;
  /** The space (or task→board resolution) exists in the local workspace. */
  spaceAvailable: boolean;
  /** Resolved board id, when available. */
  boardId: string | null;
  /** Task id for deep-linking into the task sheet, when applicable. */
  taskId: string | null;
  /**
   * The exact comment (or reply) to scroll to and highlight after the
   * destination mounts. Kept separate from the task/space target id.
   */
  commentId: string | null;
  projectId: string | null;
  /** The project exists in the local workspace (replicated). */
  projectAvailable: boolean;
  /**
   * The workspace user is a cached member of the project. Distinguishes
   * "still synchronising" (member, data not downloaded yet) from
   * "deleted/revoked" (no relationship at all).
   */
  projectMember: boolean;
}

/**
 * Notification click-through fallback ladder:
 * 1. Space comment with a locally available target → the space (with task
 *    deep-link and comment target when applicable).
 * 2. Otherwise, a locally available project → the project page.
 * 3. A project the user is a member of but has not downloaded yet →
 *    "still synchronising".
 * 4. Anything else (deleted, revoked, never accessible) → "unavailable".
 *
 * Never navigates with identifiers the user's workspace does not hold.
 */
export function planNotificationRoute(input: NotificationNavigationInput): NotificationRoute {
  if (input.hasSpaceTarget && input.spaceAvailable && input.boardId) {
    return {
      kind: "space",
      boardId: input.boardId,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.commentId ? { commentId: input.commentId } : {}),
    };
  }
  if (input.projectId && input.projectAvailable) {
    return { kind: "project", projectId: input.projectId };
  }
  if (input.projectId && input.projectMember) {
    return { kind: "none", reason: "syncing" };
  }
  if (input.hasSpaceTarget || input.projectId) {
    return { kind: "none", reason: "unavailable" };
  }
  return { kind: "none", reason: "unknown" };
}
