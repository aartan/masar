import { eq } from "drizzle-orm";

import type { AppDatabase } from "@/db";
import { boards, projectMemberships, tasks } from "@/db/schema";
import { getSyncUserIdentity } from "@/lib/server/desktop";

/**
 * Body stored when a comment with replies is deleted. The row survives so
 * replies keep their parent context; the identity and timestamp are
 * preserved, only the body is replaced.
 */
export const DELETED_COMMENT_BODY = "This comment was deleted.";

export interface CommentPermissionContext {
  /** The signed-in premium account, or null in the free local workspace. */
  actorId: string | null;
  /** Whether the comment lives in a shared project with cached memberships. */
  sharedProject: boolean;
}

/**
 * Resolve who may act on comments for one target. Comment ownership is always
 * based on the comment author, never on the caller's project role.
 */
export async function commentPermissionContext(
  database: AppDatabase,
  comment: { taskId: string | null; whiteboardId: string | null; noteId: string | null },
): Promise<CommentPermissionContext> {
  const projectId = await commentProjectId(database, comment);
  let sharedProject = false;
  if (projectId) {
    const [membership] = await database
      .select({ projectId: projectMemberships.projectId })
      .from(projectMemberships)
      .where(eq(projectMemberships.projectId, projectId))
      .limit(1);
    sharedProject = membership != null;
  }
  return {
    actorId: getSyncUserIdentity()?.id ?? null,
    sharedProject,
  };
}

/**
 * Strict author-only comment permissions.
 *
 * - A stored author id may edit and delete only when it matches the signed-in
 *   account, regardless of project role.
 * - Legacy comments without an author id are mutable only in an unshared
 *   single-user workspace; in shared projects authorship is unknown and the
 *   operation is denied.
 */
export function commentPermissions(
  comment: { authorId: string | null },
  context: CommentPermissionContext,
): { canEdit: boolean; canDelete: boolean } {
  const own =
    comment.authorId === null
      ? !context.sharedProject
      : context.actorId !== null && comment.authorId === context.actorId;
  return { canEdit: own, canDelete: own };
}

async function commentProjectId(
  database: AppDatabase,
  comment: { taskId: string | null; whiteboardId: string | null; noteId: string | null },
): Promise<string | null> {
  if (comment.taskId) {
    const [task] = await database
      .select({ boardId: tasks.boardId })
      .from(tasks)
      .where(eq(tasks.id, comment.taskId))
      .limit(1);
    if (task) return boardProjectId(database, task.boardId);
    return null;
  }
  if (comment.whiteboardId) return boardProjectId(database, comment.whiteboardId);
  if (comment.noteId) return boardProjectId(database, comment.noteId);
  return null;
}

async function boardProjectId(database: AppDatabase, boardId: string): Promise<string | null> {
  const [board] = await database
    .select({ projectId: boards.projectId })
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);
  return board?.projectId ?? null;
}
