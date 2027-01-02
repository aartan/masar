import { randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { comments } from "@/db/schema";
import { ApiError } from "@/lib/api";
import { resolveCommentRoots, resolveCommentThreadRoot } from "@/lib/comment-threads";
import {
  DELETED_COMMENT_BODY,
  commentPermissionContext,
  commentPermissions,
} from "@/lib/server/comment-permissions";
import { getSyncUserIdentity } from "@/lib/server/desktop";
import type { Comment } from "@/lib/types";
import {
  assertBoardWritable,
  assertCommentWritable,
  assertTaskWritable,
  requireTask,
} from "./queries";
import { serializeComment } from "./tasks";

export { DELETED_COMMENT_BODY } from "./comment-permissions";

/** Exactly one of the three comment targets. */
export type CommentTarget =
  | { taskId: string; whiteboardId?: never; noteId?: never }
  | { taskId?: never; whiteboardId: string; noteId?: never }
  | { taskId?: never; whiteboardId?: never; noteId: string };

function targetFields(target: CommentTarget): {
  taskId: string | null;
  whiteboardId: string | null;
  noteId: string | null;
} {
  if (target.taskId) return { taskId: target.taskId, whiteboardId: null, noteId: null };
  if (target.whiteboardId) return { taskId: null, whiteboardId: target.whiteboardId, noteId: null };
  return { taskId: null, whiteboardId: null, noteId: target.noteId! };
}

/**
 * Resolve the target's board and verify the space type matches. Comments are
 * only supported on whiteboards and notes; kanban discussions live on tasks.
 */
async function assertTargetWritable(
  database: AppDatabase,
  target: CommentTarget,
  ownerId: string,
): Promise<void> {
  if (target.taskId) {
    await assertTaskWritable(database, target.taskId, ownerId, { commentsOnly: true });
    return;
  }
  const board = await assertBoardWritable(
    database,
    target.whiteboardId ?? target.noteId!,
    ownerId,
    {
      commentsOnly: true,
    },
  );
  const expectedType = target.whiteboardId ? "whiteboard" : "note";
  if (board.type !== expectedType) {
    throw new ApiError(
      `Comments belong on ${expectedType === "whiteboard" ? "whiteboard" : "note"} spaces.`,
      400,
    );
  }
}

export async function createComment(
  target: CommentTarget,
  input: { body: string; author?: string; parentId?: string },
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment> {
  await assertTargetWritable(database, target, ownerId);
  let parentId: string | null = null;
  if (input.parentId) {
    const [parent] = await database
      .select()
      .from(comments)
      .where(eq(comments.id, input.parentId))
      .limit(1);
    if (!parent) throw new ApiError("Parent comment not found.", 400);
    const sameTarget =
      (target.taskId && parent.taskId === target.taskId) ||
      (target.whiteboardId && parent.whiteboardId === target.whiteboardId) ||
      (target.noteId && parent.noteId === target.noteId);
    if (!sameTarget) {
      throw new ApiError("Replies must target the same content as their parent.", 400);
    }

    const loadNode = async (commentId: string) => {
      const [row] = await database
        .select({
          id: comments.id,
          parentId: comments.parentId,
          createdAt: comments.createdAt,
          deleted: comments.deleted,
        })
        .from(comments)
        .where(eq(comments.id, commentId))
        .limit(1);
      return row
        ? {
            id: row.id,
            parentId: row.parentId,
            createdAt: row.createdAt.getTime(),
            deleted: row.deleted,
          }
        : undefined;
    };
    const rootNode = await resolveCommentThreadRoot(parent.id, loadNode);
    const rootId = rootNode?.id ?? parent.id;
    const root =
      rootId === parent.id ? { ...parent, deleted: parent.deleted } : await loadNode(rootId);
    if (root?.deleted) {
      throw new ApiError("Replies cannot be added to a deleted comment.", 400);
    }
    parentId = rootId;
  }

  // Author identity is never taken from the request: sync mirrors stamp the
  // premium account, the free local workspace keeps its legacy author string.
  const identity = getSyncUserIdentity();
  const id = randomUUID();
  const now = new Date();
  const authorId = identity?.id ?? null;
  const author = identity?.name ?? input.author?.trim() ?? "You";
  const fields = targetFields(target);
  await database.insert(comments).values({
    id,
    ...fields,
    author,
    authorId,
    parentId,
    body: input.body,
    deleted: false,
    edited: false,
    createdAt: now,
    updatedAt: now,
  });
  return serializeComment(
    {
      id,
      ...fields,
      author,
      authorId,
      parentId,
      body: input.body,
      deleted: false,
      edited: false,
      createdAt: now,
    },
    { canEdit: true, canDelete: true },
  );
}

export async function listComments(
  taskId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment[]> {
  await requireTask(database, taskId, ownerId);
  const rows = await database
    .select()
    .from(comments)
    .where(eq(comments.taskId, taskId))
    .orderBy(asc(comments.createdAt));
  const context = await commentPermissionContext(database, {
    taskId,
    whiteboardId: null,
    noteId: null,
  });
  return rows.map((row) => serializeComment(row, commentPermissions(row, context)));
}

export async function listBoardComments(
  boardId: string,
  type: "whiteboard" | "note",
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment[]> {
  const board = await assertBoardWritable(database, boardId, ownerId, { commentsOnly: true });
  if (board.type !== type) {
    throw new ApiError(
      `Comments belong on ${type === "whiteboard" ? "whiteboard" : "note"} spaces.`,
      400,
    );
  }
  const column = type === "whiteboard" ? comments.whiteboardId : comments.noteId;
  const rows = await database
    .select()
    .from(comments)
    .where(eq(column, boardId))
    .orderBy(asc(comments.createdAt));
  const context = await commentPermissionContext(database, {
    taskId: null,
    whiteboardId: type === "whiteboard" ? boardId : null,
    noteId: type === "note" ? boardId : null,
  });
  return rows.map((row) => serializeComment(row, commentPermissions(row, context)));
}

export async function updateComment(
  commentId: string,
  input: { body: string },
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment> {
  const comment = await assertCommentWritable(database, commentId, ownerId);
  const context = await commentPermissionContext(database, comment);
  const { canEdit } = commentPermissions(comment, context);
  if (!canEdit) {
    throw new ApiError("Only the author can edit this comment.", 403);
  }
  if (input.body === comment.body) {
    return serializeComment(comment, { canEdit: true, canDelete: true });
  }
  // Strictly later than creation so synchronization timestamps stay monotonic
  // even for same-millisecond edits. `edited` is an explicit marker, not
  // derived from the sync-owned timestamp.
  const now = new Date(Math.max(Date.now(), comment.createdAt.getTime() + 1));
  await database
    .update(comments)
    .set({ body: input.body, updatedAt: now, edited: true })
    .where(eq(comments.id, commentId));
  return serializeComment(
    { ...comment, body: input.body, updatedAt: now, edited: true },
    { canEdit: true, canDelete: true },
  );
}

export async function deleteComment(
  commentId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<{ softDeleted: boolean; comment?: Comment }> {
  const comment = await assertCommentWritable(database, commentId, ownerId);
  const context = await commentPermissionContext(database, comment);
  const { canDelete } = commentPermissions(comment, context);
  if (!canDelete) {
    throw new ApiError("Only the author can delete this comment.", 403);
  }
  const targetColumn = comment.taskId
    ? comments.taskId
    : comment.whiteboardId
      ? comments.whiteboardId
      : comments.noteId;
  const targetId = comment.taskId ?? comment.whiteboardId ?? comment.noteId;
  let hasReply = false;
  if (targetId) {
    const rows = await database
      .select({ id: comments.id, parentId: comments.parentId, createdAt: comments.createdAt })
      .from(comments)
      .where(eq(targetColumn, targetId));
    const roots = resolveCommentRoots(
      rows.map((row) => ({
        id: row.id,
        parentId: row.parentId,
        createdAt: row.createdAt.getTime(),
      })),
    );
    hasReply = rows.some((row) => row.id !== commentId && roots.get(row.id) === commentId);
  }
  if (hasReply) {
    // Preserve the thread: replace the body with a placeholder and keep the
    // row, its author identity and its timestamp.
    const now = new Date();
    await database
      .update(comments)
      .set({ body: DELETED_COMMENT_BODY, deleted: true, updatedAt: now })
      .where(eq(comments.id, commentId));
    const updatedRow = { ...comment, body: DELETED_COMMENT_BODY, deleted: true, updatedAt: now };
    return {
      softDeleted: true,
      comment: serializeComment(updatedRow, commentPermissions(comment, context)),
    };
  }
  await database.delete(comments).where(eq(comments.id, commentId));
  return { softDeleted: false };
}
