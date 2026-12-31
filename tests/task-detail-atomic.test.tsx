// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskDetailSheet } from "@/components/board/task-detail-sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProjectAssignmentDirectory, TaskDetail, TaskDetailResponse } from "@/lib/types";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
vi.mock("@/components/board/task-images-section", () => ({ TaskImagesSection: () => null }));
vi.mock("@/components/board/task-dependencies-section", () => ({
  TaskDependenciesSection: () => null,
}));
vi.mock("@/components/shared/comment-threads", () => ({ CommentThreads: () => null }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const assignment: ProjectAssignmentDirectory = {
  shared: true,
  currentUserId: "me",
  canAssign: true,
  candidates: [
    { userId: "u1", name: "Alice", role: "editor" },
    { userId: "u2", name: "Bob", role: "owner" },
  ],
  identities: [
    { userId: "u1", name: "Alice", status: "active", imageUrl: null },
    { userId: "u2", name: "Bob", status: "active", imageUrl: null },
  ],
};

const detail: TaskDetail = {
  id: "t1",
  code: "MAS-AAAAAA",
  boardId: "b1",
  columnId: "c1",
  title: "Atomic task",
  description: null,
  priority: "none",
  complexity: null,
  dueDate: null,
  assigneeId: "u1",
  assignee: { id: "u1", name: "Alice", status: "active", imageUrl: null },
  ownerId: "u2",
  owner: { id: "u2", name: "Bob", status: "active", imageUrl: null },
  position: 0,
  completedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  labelIds: [],
  subtaskCount: 0,
  subtaskDoneCount: 0,
  commentCount: 0,
  imageCount: 0,
  isBlocked: false,
  waitingOnCount: 0,
  subtasks: [],
  comments: [],
  images: [],
  dependencies: [],
  dependents: [],
};

afterEach(() => {
  cleanup();
  apiMock.mockReset();
});

describe("TaskDetailSheet atomic loading", () => {
  it("keeps the skeleton until task detail and assignment data arrive together", async () => {
    const response = deferred<TaskDetailResponse>();
    apiMock.mockReturnValue(response.promise);

    render(
      <TooltipProvider>
        <TaskDetailSheet
          task={detail}
          columns={[
            {
              id: "c1",
              boardId: "b1",
              name: "To Do",
              position: 0,
              isDone: false,
              createdAt: detail.createdAt,
              updatedAt: detail.updatedAt,
            },
          ]}
          labels={[]}
          boardProjectId="p1"
          open
          onOpenChange={vi.fn()}
          onTaskUpdated={vi.fn()}
          onTaskDeleted={vi.fn()}
          onTaskDuplicated={vi.fn()}
          onLabelCreated={vi.fn()}
        />
      </TooltipProvider>,
    );

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/tasks/t1"));
    expect(screen.getByText("Loading task")).toBeTruthy();
    expect(screen.queryByDisplayValue("Atomic task")).toBeNull();
    expect(screen.queryByText("Alice")).toBeNull();

    await act(async () => {
      response.resolve({ task: detail, assignment });
    });

    expect(screen.getByDisplayValue("Atomic task")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByText("Assignee")).toBeTruthy();
    expect(screen.getByText("Accountable for the outcome")).toBeTruthy();
    expect(screen.getByText("Responsible for the work")).toBeTruthy();
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Bob" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Alice" })).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalledWith("/api/projects/p1/assignees");
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});
