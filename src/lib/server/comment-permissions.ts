import { getSyncUserIdentity } from "@/lib/server/desktop";

/**
 * Body stored when a comment with replies is deleted. The row survives so
 * replies keep their parent context; the identity and timestamp are
 * preserved, only the body is replaced.
 */
export const DELETED_COMMENT_BODY = "This comment was deleted.";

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
