import { randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";

import { getDb, type AppDatabase } from "@/db";
import { comments } from "@/db/schema";
import { ApiError } from "@/lib/api";
import { getSyncUserIdentity } from "@/lib/server/desktop";
import type { Comment } from "@/lib/types";
import { assertCommentWritable, assertTaskWritable, requireTask } from "./queries";
import { serializeComment } from "./tasks";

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
  return serializeComment({
    id,
    taskId,
    author,
    authorId,
    parentId: input.parentId ?? null,
    body: input.body,
    deleted: false,
    createdAt: now,
  });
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
  return rows.map(serializeComment);
}

export async function deleteComment(
  commentId: string,
  ownerId: string,
  database: AppDatabase = getDb(),
): Promise<void> {
  await assertCommentWritable(database, commentId, ownerId);
  await database.delete(comments).where(eq(comments.id, commentId));
}
