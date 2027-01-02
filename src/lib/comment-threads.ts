import type { Comment } from "@/lib/types";

export interface CommentThread {
  root: Comment;
  replies: Comment[];
}

export interface ThreadParticipant {
  key: string;
  name: string;
  authorId: string | null;
}

export interface ThreadSummary {
  replyCount: number;
  participants: ThreadParticipant[];
  latestReply: Comment | null;
}

export interface ThreadNode {
  id: string;
  parentId: string | null;
  createdAt: string | number;
}

function createdValue(value: string | number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const numeric = Number(value);
    if (value.trim() !== "" && Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.MAX_SAFE_INTEGER;
}

function compareThreadNodes(a: ThreadNode, b: ThreadNode): number {
  const time = createdValue(a.createdAt) - createdValue(b.createdAt);
  if (time !== 0) return time;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Resolve the canonical root for every comment. The stored model is one-level,
 * but defensive resolution keeps legacy, orphaned or cyclic rows usable:
 *
 * - a comment without a parent (or with a missing parent) is a root;
 * - a cycle breaks deterministically at its earliest comment (then smallest id).
 */
export function resolveCommentRoots<T extends ThreadNode>(
  comments: ReadonlyArray<T>,
): Map<string, string> {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const roots = new Map<string, string>();

  function resolve(comment: T): string {
    const known = roots.get(comment.id);
    if (known) return known;

    const path: T[] = [];
    const seen = new Map<string, number>();
    let current: T | undefined = comment;
    let rootId: string;

    while (true) {
      const cached = roots.get(current!.id);
      if (cached) {
        rootId = cached;
        break;
      }
      const cycleIndex = seen.get(current!.id);
      if (cycleIndex !== undefined) {
        const cycle = path.slice(cycleIndex);
        const anchor = [...cycle].sort(compareThreadNodes)[0]!;
        rootId = anchor.id;
        break;
      }
      seen.set(current!.id, path.length);
      path.push(current!);
      if (!current!.parentId) {
        rootId = current!.id;
        break;
      }
      const parent = byId.get(current!.parentId);
      if (!parent) {
        rootId = current!.id;
        break;
      }
      current = parent;
    }

    for (const node of path) roots.set(node.id, rootId);
    return rootId;
  }

  for (const comment of comments) resolve(comment);
  return roots;
}

/**
 * Async chain resolver for persistence paths that only load ancestors on
 * demand (local comment creation, sync apply, server sync apply). Returns null
 * when the direct parent is missing.
 */
export async function resolveCommentThreadRoot<T extends ThreadNode>(
  parentId: string,
  lookup: (commentId: string) => Promise<T | undefined>,
): Promise<T | null> {
  const first = await lookup(parentId);
  if (!first) return null;

  const path: T[] = [];
  const seen = new Map<string, number>();
  let current: T | undefined = first;
  while (current) {
    const cycleIndex = seen.get(current.id);
    if (cycleIndex !== undefined) {
      return [...path.slice(cycleIndex)].sort(compareThreadNodes)[0]!;
    }
    seen.set(current.id, path.length);
    path.push(current);
    if (!current.parentId) return current;
    const next = await lookup(current.parentId);
    if (!next) return current;
    current = next;
  }
  return null;
}

/**
 * Group comments into canonical one-level threads. Roots and replies are
 * ordered chronologically (timestamp, then id) so rendering is deterministic.
 */
export function buildCommentThreads(comments: ReadonlyArray<Comment>): CommentThread[] {
  const roots = resolveCommentRoots(comments);
  const byRoot = new Map<string, CommentThread>();
  const byId = new Map(comments.map((comment) => [comment.id, comment]));

  for (const comment of comments) {
    const rootId = roots.get(comment.id) ?? comment.id;
    if (comment.id === rootId) {
      byRoot.set(rootId, { root: comment, replies: [] });
    }
  }

  for (const comment of comments) {
    const rootId = roots.get(comment.id) ?? comment.id;
    if (comment.id === rootId) continue;
    const thread = byRoot.get(rootId);
    if (thread) {
      thread.replies.push(comment);
    } else {
      // Defensive fallback: a root mapping without its row should not hide the
      // comment. Show it as its own root instead of dropping it.
      const root = byId.get(rootId) ?? comment;
      byRoot.set(root.id, { root, replies: [] });
      if (comment.id !== root.id) byRoot.get(root.id)!.replies.push(comment);
    }
  }

  for (const thread of byRoot.values()) thread.replies.sort(compareThreadNodes);
  return [...byRoot.values()].sort((a, b) => compareThreadNodes(a.root, b.root));
}

export function summarizeThread(thread: CommentThread): ThreadSummary {
  const participants: ThreadParticipant[] = [];
  const seen = new Set<string>();
  for (const reply of thread.replies) {
    const key = reply.authorId
      ? `id:${reply.authorId}`
      : `name:${reply.author.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    participants.push({
      key,
      name: reply.author,
      authorId: reply.authorId,
    });
  }
  const latest = thread.replies.length > 0 ? thread.replies[thread.replies.length - 1]! : null;
  return {
    replyCount: thread.replies.length,
    participants,
    latestReply: latest,
  };
}

export function findThreadRootId(
  comments: ReadonlyArray<Comment>,
  commentId: string,
): string | null {
  const roots = resolveCommentRoots(comments);
  return roots.get(commentId) ?? null;
}

/** Map author ids to profile image urls for avatar rendering. */
export function buildImageByAuthor(
  identities?: ReadonlyArray<{ userId: string; imageUrl?: string | null }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const identity of identities ?? []) {
    if (identity.imageUrl) map.set(identity.userId, identity.imageUrl);
  }
  return map;
}
