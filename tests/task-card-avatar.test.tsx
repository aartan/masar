// @vitest-environment jsdom
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskCard } from "@/components/board/task-card";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import type { BoardColumn, Task } from "@/lib/types";

afterEach(() => {
  cleanup();
});

const column: BoardColumn = {
  id: "column-1",
  boardId: "board-1",
  name: "To Do",
  position: 0,
  isDone: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    code: "MAS-AAAAAA",
    boardId: "board-1",
    columnId: "column-1",
    title: "Task",
    description: null,
    priority: "none",
    complexity: null,
    dueDate: null,
    assigneeId: null,
    assignee: null,
    ownerId: null,
    owner: null,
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
    ...overrides,
  };
}

function renderCard(item: Task) {
  render(
    <DndContext>
      <SortableContext items={[item.id]}>
        <TaskCard
          task={item}
          column={column}
          columns={[column]}
          labels={[]}
          readOnly
          onOpen={vi.fn()}
          onDuplicate={vi.fn()}
          onMoveTo={vi.fn()}
          onMoveToBoard={vi.fn()}
          onDelete={vi.fn()}
        />
      </SortableContext>
    </DndContext>,
  );
}

describe("TaskCard assignee avatar", () => {
  it("does not render an avatar for an unassigned task", () => {
    renderCard(task());
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("reserves the avatar slot without rendering placeholder initials for an unknown assignee", () => {
    renderCard(
      task({
        assigneeId: "u1",
        assignee: {
          id: "u1",
          name: "Unknown user",
          status: "unknown",
          imageUrl: null,
        },
      }),
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("UU")).toBeNull();
    const pending = document.querySelector('[data-slot="avatar-pending"]');
    expect(pending).not.toBeNull();
    expect(pending?.getAttribute("class")).toContain("size-5");
    expect(pending?.getAttribute("aria-hidden")).toBe("true");
  });

  it("renders an avatar-only indicator for an assigned task", () => {
    renderCard(
      task({
        assigneeId: "u1",
        assignee: {
          id: "u1",
          name: "Alice Smith",
          status: "active",
          imageUrl: null,
        },
      }),
    );
    expect(screen.getByRole("img", { name: "Alice Smith" })).toBeTruthy();
    expect(screen.getByText("AS")).toBeTruthy();
    const fallback = document.querySelector('[data-slot="avatar-fallback"]');
    expect(fallback?.getAttribute("class")).toContain(avatarColorForUserId("u1").background);
    expect(fallback?.getAttribute("class")).toContain("text-white");
    expect(screen.queryByText("Alice Smith")).toBeNull();
  });

  it("uses the deleted-user avatar without retaining initials", () => {
    renderCard(
      task({
        assigneeId: "u1",
        assignee: {
          id: "u1",
          name: "Deleted user",
          status: "deleted",
          imageUrl: null,
        },
      }),
    );
    expect(screen.getByRole("img", { name: "Deleted user" })).toBeTruthy();
    expect(screen.queryByText("DU")).toBeNull();
  });
});
