// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { CommentThreads } from "@/components/shared/comment-threads";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import { api } from "@/lib/client-api";
import type { Comment } from "@/lib/types";

vi.mock("@/lib/client-api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const mockedApi = vi.mocked(api);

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

function renderThreads(
  comments: Comment[],
  options: {
    targetCommentId?: string | null;
    unreadThreadIds?: ReadonlySet<string>;
    onOpenThread?: (rootId: string, options: { focusComposer: boolean }) => void;
  } = {},
) {
  return render(
    <CommentThreads
      comments={comments}
      createCommentPath="/api/tasks/task-1/comments"
      onCommentsChange={() => {}}
      onOpenThread={options.onOpenThread}
      targetCommentId={options.targetCommentId}
      unreadThreadIds={options.unreadThreadIds}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("one-level comment threads", () => {
  it("shows only roots with a preview and flattens nested legacy replies", () => {
    renderThreads([
      comment("root"),
      comment("reply-1", {
        parentId: "root",
        author: "Bob",
        authorId: "user-bob",
        createdAt: "2026-06-01T12:01:00.000Z",
      }),
      comment("reply-2", {
        parentId: "reply-1",
        author: "Carol",
        authorId: "user-carol",
        body: "Latest legacy reply",
        createdAt: "2026-06-01T12:02:00.000Z",
      }),
    ]);

    expect(screen.getByText("Body of root")).toBeTruthy();
    expect(document.querySelector('[data-comment-id="reply-1"]')).toBeNull();
    expect(document.querySelector('[data-comment-id="reply-2"]')).toBeNull();
    expect(screen.getByText("2 replies")).toBeTruthy();
    expect(screen.getByText(/Latest legacy reply/)).toBeTruthy();
  });

  it("keeps orphaned comments visible as roots", () => {
    renderThreads([comment("orphan", { parentId: "missing-parent" })]);
    expect(screen.getByText("Body of orphan")).toBeTruthy();
  });

  it("opens the thread panel from Reply, requesting composer focus", () => {
    const onOpenThread = vi.fn();
    renderThreads([comment("root", { author: "Bob" })], { onOpenThread });

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(onOpenThread).toHaveBeenCalledWith("root", { focusComposer: true });
  });

  it("opens the thread panel from the preview without stealing focus", () => {
    const onOpenThread = vi.fn();
    renderThreads([comment("root"), comment("reply-1", { parentId: "root", author: "Bob" })], {
      onOpenThread,
    });

    fireEvent.click(screen.getByRole("button", { name: /Open thread: 1 reply/ }));
    expect(onOpenThread).toHaveBeenCalledWith("root", { focusComposer: false });
  });

  it("shows an unread marker only for threads with unread reply notifications", () => {
    renderThreads(
      [
        comment("root"),
        comment("reply-1", { parentId: "root", author: "Bob" }),
        comment("other-root"),
        comment("reply-2", { parentId: "other-root", author: "Carol" }),
      ],
      { unreadThreadIds: new Set(["root"]) },
    );

    expect(screen.getAllByText("New")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Open thread: 1 reply, unread/ })).toBeTruthy();
  });
});

describe("comment author avatars", () => {
  it("colours comment avatars deterministically from the author id", () => {
    const { container } = render(
      <CommentThreads
        comments={[comment("root", { author: "Alice" })]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
      />,
    );
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    const classes = fallback?.getAttribute("class") ?? "";
    expect(classes).toMatch(/bg-\[#[0-9a-f]{6}\]/);
    expect(classes).toContain("text-white");
  });

  it("gives different authors distinct fallback colours", () => {
    const { container } = render(
      <CommentThreads
        comments={[
          comment("alice", { author: "Alice", authorId: "alice" }),
          comment("bob", { author: "Bob", authorId: "bob" }),
        ]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
      />,
    );
    const fallbackClass = (id: string) =>
      container
        .querySelector(`[data-comment-id="${id}"] [data-slot="avatar-fallback"]`)
        ?.getAttribute("class") ?? "";
    expect(fallbackClass("alice")).toContain(avatarColorForUserId("alice").background);
    expect(fallbackClass("bob")).toContain(avatarColorForUserId("bob").background);
    expect(fallbackClass("alice")).not.toBe(fallbackClass("bob"));
  });

  it("shows the profile picture for a known author", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container } = render(
      <CommentThreads
        comments={[comment("root", { author: "Alice" })]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
        identities={[
          {
            userId: "user-alice",
            name: "Alice",
            status: "active",
            imageUrl: "/api/images/alice-avatar",
          },
        ]}
      />,
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/api/images/alice-avatar");
  });

  it("falls back to coloured initials when the author's picture fails to load", () => {
    type Listener = () => void;
    const listeners = new Map<string, Set<Listener>>();
    class FailingImage {
      complete = false;
      naturalWidth = 0;
      src = "";
      addEventListener(type: string, listener: Listener) {
        const set = listeners.get(type) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(type, set);
      }
      removeEventListener(type: string, listener: Listener) {
        listeners.get(type)?.delete(listener);
      }
    }
    vi.stubGlobal("Image", FailingImage);

    const { container } = render(
      <CommentThreads
        comments={[comment("root", { author: "Alice Smith" })]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
        identities={[
          {
            userId: "user-alice",
            name: "Alice Smith",
            status: "active",
            imageUrl: "/api/images/broken-avatar",
          },
        ]}
      />,
    );

    act(() => {
      for (const listener of listeners.get("error") ?? []) listener();
    });

    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    expect(fallback?.textContent).toBe("AS");
    expect(fallback?.getAttribute("class")).toContain(
      avatarColorForUserId("user-alice").background,
    );
    expect(fallback?.getAttribute("class")).toContain("text-white");
    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps the muted fallback for legacy comments without an author id", () => {
    const { container } = render(
      <CommentThreads
        comments={[comment("legacy", { author: "Old Author", authorId: null })]}
        createCommentPath="/api/tasks/task-1/comments"
        onCommentsChange={() => {}}
      />,
    );
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    const classes = fallback?.getAttribute("class") ?? "";
    expect(classes).toContain("bg-muted");
    expect(classes).not.toMatch(/bg-\[#/);
  });
});

describe("comment editing and deletion", () => {
  it("shows an Edited label on edited comments only", () => {
    renderThreads([comment("plain"), comment("changed", { edited: true, body: "Revised" })]);

    expect(screen.getByText("Edited")).toBeTruthy();
    // Exactly one label: the unedited comment must not show it.
    expect(screen.getAllByText("Edited")).toHaveLength(1);
  });

  it("does not show an Edited label on deleted comments", () => {
    renderThreads([
      comment("gone", { edited: true, deleted: true, body: "This comment was deleted." }),
    ]);
    expect(screen.queryByText("Edited")).toBeNull();
  });

  it("confirms before deleting a comment", () => {
    mockedApi.mockResolvedValue({ ok: true, softDeleted: false });

    renderThreads([comment("root", { author: "Alice" })]);

    const row = document.querySelector('[data-comment-id="root"]')!;
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Delete comment" }));

    // The confirmation dialog appears and nothing was sent yet.
    expect(mockedApi).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/delete this comment/i)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete comment" }));
    expect(mockedApi).toHaveBeenCalledWith("/api/comments/root", { method: "DELETE" });
  });

  it("cancelling the confirmation leaves the comment untouched", () => {
    renderThreads([comment("root", { author: "Alice" })]);

    const row = document.querySelector('[data-comment-id="root"]')!;
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Delete comment" }));

    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mockedApi).not.toHaveBeenCalled();
    expect(screen.getByText("Body of root")).toBeTruthy();
  });
});
