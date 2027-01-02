// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
    taskId: null,
    whiteboardId: "board-1",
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
});

describe("comment targeting", () => {
  it("highlights and scrolls to a root target inside the panel list", async () => {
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

    expect(
      container.querySelector('[data-comment-id="target"] .comment-target-highlight'),
    ).not.toBeNull();
    const list = container.querySelector(".overflow-y-auto")!;
    expect(list).not.toBeNull();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.instances[0]).toBe(list);
  });

  it("opens the thread panel directly for a reply target and highlights the reply", async () => {
    const scrollTo = installScrollSpy();
    mockedApi.mockResolvedValueOnce({
      comments: [
        comment({ id: "root", body: "Root comment" }),
        comment({
          id: "reply-1",
          parentId: "root",
          body: "Target reply",
          author: "Bob",
          authorId: "user-bob",
          createdAt: "2026-06-01T12:01:00.000Z",
        }),
      ],
    });

    const { container } = render(
      <CommentsPanel boardId="board-1" open onClose={() => {}} targetCommentId="reply-1" />,
    );

    await waitFor(() => expect(screen.getByText("Thread")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Back to comments" })).toBeTruthy();
    expect(screen.getByText("Root comment")).toBeTruthy();
    expect(
      container.querySelector('[data-comment-id="reply-1"] .comment-target-highlight'),
    ).not.toBeNull();

    const repliesScroller = container.querySelector(".overflow-y-auto")!;
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.instances[0]).toBe(repliesScroller);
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

  it("returns to the main list from a thread and restores its scroll position", async () => {
    mockedApi.mockResolvedValueOnce({
      comments: [
        comment({ id: "root", body: "Root comment" }),
        comment({ id: "reply-1", parentId: "root", body: "Reply" }),
        comment({ id: "second", body: "Second root" }),
      ],
    });
    const { container } = render(
      <CommentsPanel boardId="board-1" open onClose={() => {}} targetCommentId={null} />,
    );
    await waitFor(() => expect(screen.getByText("Root comment")).toBeTruthy());

    const list = container.querySelector(".overflow-y-auto") as HTMLElement;
    list.scrollTop = 140;
    fireEvent.click(screen.getByRole("button", { name: /Open thread: 1 reply/ }));
    expect(screen.getByText("Thread")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to comments" }));
    await waitFor(() => expect(screen.getByText("Second root")).toBeTruthy());
    const restored = container.querySelector(".overflow-y-auto") as HTMLElement;
    expect(restored.scrollTop).toBe(140);
  });
});
