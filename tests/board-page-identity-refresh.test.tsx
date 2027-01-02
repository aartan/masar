// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardPage } from "@/pages/board-page";

const { apiMock, boardViewMock, useProjectAccessMock, useWorkspaceMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  boardViewMock: vi.fn(),
  useProjectAccessMock: vi.fn(),
  useWorkspaceMock: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock("@/components/layout/workspace-provider", () => ({
  useWorkspace: (...args: unknown[]) => useWorkspaceMock(...args),
}));

vi.mock("@/lib/use-project-access", () => ({
  useProjectAccess: (...args: unknown[]) => useProjectAccessMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

vi.mock("@/components/shared/access-revoked-dialog", () => ({
  AccessRevokedDialog: () => null,
}));

vi.mock("@/components/board/board-view", () => ({
  BoardView: (props: unknown) => boardViewMock(props),
}));

function boardResponse(assigneeName: string) {
  return {
    board: {
      id: "b1",
      projectId: "p1",
      type: "kanban",
      name: "Board",
      description: null,
      folderId: null,
      position: 0,
      rememberViewport: true,
      noteFormat: null,
      taskCount: 1,
      doneCount: 0,
      columnCount: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    columns: [],
    tasks: [
      {
        id: "t1",
        assigneeId: "u1",
        assignee: {
          id: "u1",
          name: assigneeName,
          status: assigneeName === "Unknown user" ? "unknown" : "active",
          imageUrl: null,
        },
      },
    ],
    labels: [],
  };
}

beforeEach(() => {
  apiMock.mockReset();
  boardViewMock.mockReset();
  useProjectAccessMock.mockReset();
  useWorkspaceMock.mockReset();
  useWorkspaceMock.mockReturnValue({ projects: [], boards: [] });
  useProjectAccessMock.mockReturnValue({
    revoked: false,
    readOnly: false,
    reason: null,
    canComment: true,
  });
  boardViewMock.mockImplementation(
    ({
      initialData,
      refreshToken,
    }: {
      initialData: { tasks: Array<{ assignee: { name: string } | null }> };
      refreshToken?: number;
    }) => (
      <div data-testid="board-view" data-refresh-token={String(refreshToken ?? 0)}>
        {initialData.tasks.map((task) => task.assignee?.name ?? "Unassigned").join(",")}
      </div>
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BoardPage assignment identity refresh", () => {
  it("refreshes stale task assignees when the assignment directory changes", async () => {
    let assigneeName = "Unknown user";
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/boards/b1") return { board: boardResponse(assigneeName) };
      throw new Error(`Unexpected path ${path}`);
    });

    render(
      <MemoryRouter initialEntries={["/boards/b1"]}>
        <Routes>
          <Route path="/boards/:boardId" element={<BoardPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId("board-view").textContent).toBe("Unknown user"));
    expect(screen.getByTestId("board-view").getAttribute("data-refresh-token")).toBe("0");

    assigneeName = "Maya Ahmed";
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("masar:assignees-changed", { detail: { projectId: "p1" } }),
      );
    });

    await waitFor(() => expect(screen.getByTestId("board-view").textContent).toBe("Maya Ahmed"));
    expect(screen.getByTestId("board-view").getAttribute("data-refresh-token")).toBe("1");
    expect(apiMock).toHaveBeenCalledTimes(2);
  });
});
