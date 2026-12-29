import { eq } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { boards, tasks } from "@/db/schema";
import { workspaceRole } from "@/lib/server/collaboration";
import { getSyncUserIdentity } from "@/lib/server/desktop";

/**
 * Body stored when a comment with replies is deleted. The row survives so
 * replies keep their parent context; the identity and timestamp are
 * preserved, only the body is replaced.
 */
export const DELETED_COMMENT_BODY = "This comment was deleted.";

/**
 * Whether the workspace user owns the project containing a comment.
 * Ownership comes from the cached project membership (the premium API is the
 * authority): the owner may moderate (delete) any comment, while members can
 * only act on their own. Unshared local projects have no membership rows, so
 * the workspace user is the owner by definition. Comments without a project
 * reference are legacy local rows and likewise belong to the owner.
 */
export async function isCommentProjectOwner(
  database: AppDatabase,
  comment: { taskId: string | null; whiteboardId: string | null; noteId: string | null },
): Promise<boolean> {
  let projectId: string | null = null;
  if (comment.taskId) {
    const [task] = await database
      .select({ boardId: tasks.boardId })
      .from(tasks)
      .where(eq(tasks.id, comment.taskId))
      .limit(1);
    if (task) projectId = await boardProjectId(database, task.boardId);
  } else if (comment.whiteboardId) {
    projectId = await boardProjectId(database, comment.whiteboardId);
  } else if (comment.noteId) {
    projectId = await boardProjectId(database, comment.noteId);
  }
  if (!projectId) return true;
  const role = await workspaceRole(database, projectId);
  // No membership row means an unshared local project: the workspace user is
  // the owner. A shared project with a non-owner role is not.
  return role === null || role === "owner";
}

async function boardProjectId(database: AppDatabase, boardId: string): Promise<string | null> {
  const [board] = await database
    .select({ projectId: boards.projectId })
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);
  return board?.projectId ?? null;
}

/**
 * Who may act on a comment, from the perspective of the current workspace
 * user. `isOwner` marks that the workspace user owns the project containing
 * the comment (membership-based role checks extend this later).
 *
 * - Authors may edit and delete their own comments.
 * - Legacy comments without an author id predate identity tracking and
 *   belong to the project owner, so only the owner may act on them.
 * - Project owners may moderate (delete) any comment, but edit only their own.
 */
export function commentPermissions(
  comment: { authorId: string | null },
  isOwner: boolean,
): { canEdit: boolean; canDelete: boolean } {
  const identity = getSyncUserIdentity();
  const own =
    comment.authorId === null ? isOwner : identity != null && comment.authorId === identity.id;
  return { canEdit: own, canDelete: own || isOwner };
}
