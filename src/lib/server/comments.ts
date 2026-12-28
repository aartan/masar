import { randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { comments } from "@/db/schema";
import { ApiError } from "@/lib/api";
import { DELETED_COMMENT_BODY, commentPermissions } from "@/lib/server/comment-permissions";
import { getSyncUserIdentity } from "@/lib/server/desktop";
import type { Comment } from "@/lib/types";
import { assertCommentWritable, assertTaskWritable, requireTask } from "./queries";
import { serializeComment } from "./tasks";

export { DELETED_COMMENT_BODY } from "./comment-permissions";

export async function createComment(
  taskId: string,
  input: { body: string; author?: string; parentId?: string },
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment> {
  await assertTaskWritable(database, taskId, ownerId);
  if (input.parentId) {
    const [parent] = await database
      .select({ id: comments.id, taskId: comments.taskId })
      .from(comments)
      .where(eq(comments.id, input.parentId));
    if (!parent) throw new ApiError("Parent comment not found.", 400);
    if (parent.taskId !== taskId) {
      throw new ApiError("Replies must target the same task as their parent.", 400);
    }
  }

  // Author identity is never taken from the request: sync mirrors stamp the
  // premium account, the free local workspace keeps its legacy author string.
  const identity = getSyncUserIdentity();
  const id = randomUUID();
  const now = new Date();
  const authorId = identity?.id ?? null;
  const author = identity?.name ?? input.author?.trim() ?? "You";
  await database.insert(comments).values({
    id,
    taskId,
    author,
    authorId,
    parentId: input.parentId ?? null,
    body: input.body,
    deleted: false,
    createdAt: now,
    updatedAt: now,
  });
  return serializeComment(
    {
      id,
      taskId,
      author,
      authorId,
      parentId: input.parentId ?? null,
      body: input.body,
      deleted: false,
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
  // Reads are scoped to the caller's own boards, so every listed comment sits
  // in a project the workspace user owns.
  return rows.map((row) => serializeComment(row, commentPermissions(row, true)));
}

export async function updateComment(
  commentId: string,
  input: { body: string },
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<Comment> {
  const comment = await assertCommentWritable(database, commentId, ownerId);
  const { canEdit } = commentPermissions(comment, true);
  if (!canEdit) {
    throw new ApiError("Only the author can edit this comment.", 403);
  }
  const now = new Date();
  await database
    .update(comments)
    .set({ body: input.body, updatedAt: now })
    .where(eq(comments.id, commentId));
  return serializeComment(
    { ...comment, body: input.body, updatedAt: now },
    { canEdit: true, canDelete: true },
  );
}

export async function deleteComment(
  commentId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<{ softDeleted: boolean; comment?: Comment }> {
  const comment = await assertCommentWritable(database, commentId, ownerId);
  const { canDelete } = commentPermissions(comment, true);
  if (!canDelete) {
    throw new ApiError("Only the author or the project owner can delete this comment.", 403);
  }
  const [reply] = await database
    .select({ id: comments.id })
    .from(comments)
    .where(eq(comments.parentId, commentId))
    .limit(1);
  if (reply) {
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
      comment: serializeComment(updatedRow, commentPermissions(comment, true)),
    };
  }
  await database.delete(comments).where(eq(comments.id, commentId));
  return { softDeleted: false };
}
