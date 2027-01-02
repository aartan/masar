import { describe, expect, it } from "vitest";

import { buildCommentThreads, findThreadRootId, summarizeThread } from "@/lib/comment-threads";
import type { Comment } from "@/lib/types";

function comment(id: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    taskId: "task-1",
    whiteboardId: null,
    noteId: null,
    author: "Alice",
    authorId: "user-alice",
    parentId: null,
    body: `Body of ${id}`,
    deleted: false,
    createdAt: "2026-06-01T12:00:00.000Z",
    edited: false,
    canEdit: true,
    canDelete: true,
    ...overrides,
  };
}

describe("buildCommentThreads", () => {
  it("groups replies under their root in chronological order", () => {
    const threads = buildCommentThreads([
      comment("root", { createdAt: "2026-06-01T10:00:00.000Z" }),
      comment("r2", {
        parentId: "root",
        createdAt: "2026-06-01T12:00:00.000Z",
        author: "Carol",
        authorId: "user-carol",
      }),
      comment("r1", {
        parentId: "root",
        createdAt: "2026-06-01T11:00:00.000Z",
        author: "Bob",
        authorId: "user-bob",
      }),
      comment("other-root", { createdAt: "2026-06-01T09:00:00.000Z", author: "Dan" }),
    ]);

    expect(threads.map((thread) => thread.root.id)).toEqual(["other-root", "root"]);
    expect(threads[1]?.replies.map((reply) => reply.id)).toEqual(["r1", "r2"]);
  });

  it("flattens arbitrary-depth legacy chains under their root without losing comments", () => {
    const threads = buildCommentThreads([
      comment("root"),
      comment("reply-1", { parentId: "root", author: "Bob", authorId: "user-bob" }),
      comment("reply-2", {
        parentId: "reply-1",
        author: "Carol",
        authorId: "user-carol",
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
      comment("reply-3", {
        parentId: "reply-2",
        author: "Dave",
        authorId: "user-dave",
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
    ]);

    expect(threads).toHaveLength(1);
    expect(threads[0]?.root.id).toBe("root");
    expect(threads[0]?.replies.map((reply) => reply.id)).toEqual(["reply-1", "reply-2", "reply-3"]);
  });

  it("treats an orphaned chain as rooted at its highest comment", () => {
    const threads = buildCommentThreads([
      comment("orphan", { parentId: "missing", author: "Bob", authorId: "user-bob" }),
      comment("child", { parentId: "orphan", author: "Carol", authorId: "user-carol" }),
    ]);

    expect(threads).toHaveLength(1);
    expect(threads[0]?.root.id).toBe("orphan");
    expect(threads[0]?.replies.map((reply) => reply.id)).toEqual(["child"]);
  });

  it("breaks cycles deterministically using the earliest comment as root", () => {
    const threads = buildCommentThreads([
      comment("b", {
        parentId: "a",
        author: "Bob",
        authorId: "user-bob",
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
      comment("a", {
        parentId: "b",
        author: "Alice",
        authorId: "user-alice",
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
      comment("child", {
        parentId: "b",
        author: "Carol",
        authorId: "user-carol",
        createdAt: "2026-06-01T12:03:00.000Z",
      }),
    ]);

    expect(threads).toHaveLength(1);
    expect(threads[0]?.root.id).toBe("a");
    expect(threads[0]?.replies.map((reply) => reply.id)).toEqual(["b", "child"]);
  });

  it("keeps a self-referencing comment as a single root", () => {
    const threads = buildCommentThreads([comment("loop", { parentId: "loop" })]);

    expect(threads).toHaveLength(1);
    expect(threads[0]?.root.id).toBe("loop");
    expect(threads[0]?.replies).toEqual([]);
  });
});

describe("summarizeThread", () => {
  it("reports reply count, distinct participants and the latest reply", () => {
    const threads = buildCommentThreads([
      comment("root"),
      comment("r1", {
        parentId: "root",
        author: "Bob",
        authorId: "user-bob",
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
      comment("r2", {
        parentId: "root",
        author: "Bob",
        authorId: "user-bob",
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
      comment("r3", {
        parentId: "root",
        author: "Carol",
        authorId: "user-carol",
        createdAt: "2026-06-01T12:03:00.000Z",
      }),
    ]);

    const summary = summarizeThread(threads[0]!);
    expect(summary.replyCount).toBe(3);
    expect(summary.participants.map((participant) => participant.name)).toEqual(["Bob", "Carol"]);
    expect(summary.latestReply?.id).toBe("r3");
  });

  it("deduplicates legacy participants by author name when author ids are absent", () => {
    const threads = buildCommentThreads([
      comment("root", { authorId: null }),
      comment("r1", {
        parentId: "root",
        author: "Legacy Bob",
        authorId: null,
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
      comment("r2", {
        parentId: "root",
        author: "Legacy Bob",
        authorId: null,
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
    ]);

    const summary = summarizeThread(threads[0]!);
    expect(summary.participants).toHaveLength(1);
    expect(summary.participants[0]?.name).toBe("Legacy Bob");
  });
});

describe("findThreadRootId", () => {
  it("resolves a nested reply to its canonical root", () => {
    const comments = [
      comment("root"),
      comment("reply", { parentId: "root" }),
      comment("nested", { parentId: "reply" }),
    ];

    expect(findThreadRootId(comments, "nested")).toBe("root");
    expect(findThreadRootId(comments, "reply")).toBe("root");
    expect(findThreadRootId(comments, "root")).toBe("root");
    expect(findThreadRootId(comments, "missing")).toBeNull();
  });
});
