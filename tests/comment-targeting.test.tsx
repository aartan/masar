// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { CommentThreads } from "@/components/shared/comment-threads";
import { CommentsPanel } from "@/components/shared/comments-panel";
import { api } from "@/lib/client-api";
import type { Comment } from "@/lib/types";

vi.mock("@/lib/client-api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const mockedApi = vi.mocked(api);

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: "comment-1",
    taskId: "task-1",
    whiteboardId: null,
    noteId: null,
    author: "Alice",
    authorId: "user-alice",
    parentId: null,
    body: "Hello",
    deleted: false,
    createdAt: "2026-06-01T12:00:00.000Z",
    edited: false,
    canEdit: true,
    canDelete: true,
    ...overrides,
  };
}

/** jsdom has no scrollTo: install a spy and restore it between tests. */
function installScrollSpy() {
  const scrollTo = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value: scrollTo,
  });
  return scrollTo;
}

describe("comment targeting", () => {
  afterEach(() => {
    vi.clearAllMocks();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it("marks every comment and reply row with its id and highlights the target", () => {
    const reply = comment({ id: "reply-1", parentId: "comment-1", body: "Reply" });
    render(
      <CommentThreads
        comments={[comment(), reply]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
        targetCommentId="reply-1"
      />,
    );

    const rows = document.querySelectorAll("[data-comment-id]");
    expect(Array.from(rows).map((row) => row.getAttribute("data-comment-id"))).toEqual([
      "comment-1",
      "reply-1",
    ]);

    // The reply bubble carries the highlight; the parent's does not. (The
    // reply list nests inside the parent row, so count globally rather than
    // querying through the parent's subtree.)
    const replyRow = document.querySelector('[data-comment-id="reply-1"]')!;
    const highlighted = replyRow.querySelector(".comment-target-highlight");
    expect(highlighted).not.toBeNull();
    expect(highlighted?.textContent).toContain("Reply");
    expect(document.querySelectorAll(".comment-target-highlight")).toHaveLength(1);
  });

  it("scrolls only the panel's own container to the target after the list loads", async () => {
    const scrollTo = installScrollSpy();

    mockedApi.mockResolvedValueOnce({
      comments: [
        comment({ id: "a", body: "First" }),
        comment({ id: "target", body: "Second" }),
        comment({ id: "c", body: "Third" }),
      ],
    });

    const { container } = render(
      <CommentsPanel boardId="board-1" open onClose={() => {}} targetCommentId="target" />,
    );
    expect(screen.getByText("Loading comments…")).toBeTruthy();

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedApi).toHaveBeenCalledWith("/api/boards/board-1/comments");
    expect(
      container.querySelector('[data-comment-id="target"] .comment-target-highlight'),
    ).not.toBeNull();

    // Exactly one scroll, and it is the panel's own list container — never
    // the page or any other ancestor.
    const list = container.querySelector(".overflow-y-auto")!;
    expect(list).not.toBeNull();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.instances[0]).toBe(list);
  });

  it("never scrolls when the target comment no longer exists", async () => {
    const scrollTo = installScrollSpy();

    mockedApi.mockResolvedValueOnce({
      comments: [comment({ id: "a", body: "Only" })],
    });

    const { container } = render(
      <CommentsPanel boardId="board-1" open onClose={() => {}} targetCommentId="gone" />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('[data-comment-id="gone"]')).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
