// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

import { CommentsPanel } from "@/components/shared/comments-panel";
import type { Comment } from "@/lib/types";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

function comment(id: string): Comment {
  return {
    id,
    taskId: null,
    whiteboardId: "b1",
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
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CommentsPanel identity loading", () => {
  it("passes assignment-directory identities to comment avatars", async () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);

    apiMock.mockImplementation((path: string) => {
      if (path.includes("/boards/b1/comments")) {
        return Promise.resolve({ comments: [comment("c1")] });
      }
      if (path.includes("/projects/p1/assignees")) {
        return Promise.resolve({
          shared: true,
          currentUserId: null,
          canAssign: false,
          candidates: [],
          identities: [
            {
              userId: "user-alice",
              name: "Alice",
              status: "active",
              imageUrl: "/api/images/av-1",
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    render(<CommentsPanel boardId="b1" open projectId="p1" onClose={() => {}} />);

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/assignees"));
    await waitFor(() => {
      const image = document.querySelector("img");
      expect(image?.getAttribute("src")).toBe("/api/images/av-1");
    });
  });

  it("skips the directory fetch when the board has no project", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.includes("/boards/b1/comments")) {
        return Promise.resolve({ comments: [comment("c1")] });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    render(<CommentsPanel boardId="b1" open projectId={null} onClose={() => {}} />);

    await waitFor(() => expect(screen.getByText("Body of c1")).toBeTruthy());
    const directoryCalls = apiMock.mock.calls.filter((call) =>
      String(call[0]).includes("assignees"),
    );
    expect(directoryCalls).toHaveLength(0);
  });

  it("still renders comments when the directory fetch fails", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.includes("/boards/b1/comments")) {
        return Promise.resolve({ comments: [comment("c1")] });
      }
      return Promise.reject(new Error("directory unavailable"));
    });

    render(<CommentsPanel boardId="b1" open projectId="p1" onClose={() => {}} />);

    await waitFor(() => expect(screen.getByText("Body of c1")).toBeTruthy());
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/assignees"));
  });

  it("refetches identities when the assignment directory changes", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.includes("/boards/b1/comments")) {
        return Promise.resolve({ comments: [comment("c1")] });
      }
      if (path.includes("/projects/p1/assignees")) {
        return Promise.resolve({
          shared: true,
          currentUserId: null,
          canAssign: false,
          candidates: [],
          identities: [],
        });
      }
      return Promise.reject(new Error(`Unexpected path ${path}`));
    });

    render(<CommentsPanel boardId="b1" open projectId="p1" onClose={() => {}} />);

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/assignees"));

    window.dispatchEvent(
      new CustomEvent("masar:assignees-changed", { detail: { projectId: "p1" } }),
    );

    await waitFor(() => {
      const directoryCalls = apiMock.mock.calls.filter((call) =>
        String(call[0]).includes("assignees"),
      );
      expect(directoryCalls).toHaveLength(2);
    });
  });
});
