// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CommentsPanel } from "@/components/shared/comments-panel";
import { api } from "@/lib/client-api";
import type { Comment } from "@/lib/types";

vi.mock("@/lib/client-api", () => ({
  api: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock("@/lib/use-shared-projects", () => ({
  useCollaborationEnabled: () => true,
}));

const mockedApi = vi.mocked(api);

function comment(id: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    taskId: null,
    whiteboardId: "board-1",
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

function notification(id: string, type: string, commentId: string, read = false) {
  return {
    id,
    type,
    actorName: "Bob",
    projectId: "p1",
    projectName: "Shared",
    entityType: "whiteboard",
    entityId: "board-1",
    commentId,
    boardName: "Board",
    commentPreview: "Preview",
    createdAt: "2026-06-01T12:01:00.000Z",
    read,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
});

describe("notification-backed thread unread", () => {
  it("marks only the opened thread's unread reply notifications read", async () => {
    (window as unknown as { masarDesktop?: unknown }).masarDesktop = {
      initialAuthenticated: true,
      getSyncStatus: async () => ({ phase: "idle" }),
      onSyncStatus: () => () => {},
      onNotification: () => () => {},
    };
    mockedApi.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/boards/board-1/comments") {
        return {
          comments: [
            comment("root"),
            comment("reply-1", { parentId: "root" }),
            comment("other-root"),
            comment("reply-2", { parentId: "other-root" }),
          ],
        };
      }
      if (path === "/api/notifications") {
        return {
          notifications: [
            notification("n-reply", "reply", "reply-1"),
            notification("n-other", "reply", "reply-2"),
            notification("n-comment", "comment", "root"),
          ],
        };
      }
      if (path === "/api/notifications/read-all") {
        expect(JSON.parse(String(init?.body))).toEqual({ ids: ["n-reply"] });
        return { ok: true };
      }
      throw new Error(`Unexpected path ${path}`);
    });

    render(<CommentsPanel boardId="board-1" open onClose={() => {}} />);

    await waitFor(() => expect(screen.getAllByText("New")).toHaveLength(2));
    const rootList = document.querySelector('[data-comment-id="root"]')!.closest("li")!;
    fireEvent.click(rootList.querySelector('button[aria-label^="Open thread"]')!);

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        "/api/notifications/read-all",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ids: ["n-reply"] }),
        }),
      ),
    );
    expect(screen.getByRole("complementary", { name: "Thread" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to comments" }));
    await waitFor(() => expect(screen.getByText("Body of other-root")).toBeTruthy());
    // The unread reply notification was marked read optimistically; the other
    // thread's unread marker remains.
    await waitFor(() => expect(screen.getAllByText("New")).toHaveLength(1));
  });
});
