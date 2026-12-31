// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AssigneeLabel,
  DELETED_USER_TOOLTIP,
  FORMER_COLLABORATOR_TOOLTIP,
  TaskAssigneeField,
} from "@/components/shared/task-assignee";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProjectAssignmentDirectory, TaskAssignee } from "@/lib/types";

function renderLabel(assignee: TaskAssignee | null, completed = false) {
  return render(
    <TooltipProvider>
      <AssigneeLabel assignee={assignee} completed={completed} />
    </TooltipProvider>,
  );
}

function directory(overrides: Partial<ProjectAssignmentDirectory> = {}) {
  return {
    shared: true,
    currentUserId: "me",
    canAssign: true,
    candidates: [{ userId: "me", name: "Me", role: "owner" as const }],
    identities: [{ userId: "me", name: "Me", status: "active" as const, imageUrl: null }],
    ...overrides,
  } satisfies ProjectAssignmentDirectory;
}

afterEach(() => {
  cleanup();
});

describe("AssigneeLabel", () => {
  it("shows the amber warning and exact tooltip for a former collaborator on an incomplete task", () => {
    renderLabel({ id: "u1", name: "Alice", status: "former", imageUrl: null });
    const badge = screen.getByText("Former collaborator");
    expect(badge.getAttribute("title")).toBe(FORMER_COLLABORATOR_TOOLTIP);
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("hides the warning on completed tasks", () => {
    renderLabel({ id: "u1", name: "Alice", status: "former", imageUrl: null }, true);
    expect(screen.queryByText("Former collaborator")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("uses the deleted-account tooltip and Deleted user label", () => {
    renderLabel({ id: "u1", name: "Deleted user", status: "deleted", imageUrl: null });
    const badge = screen.getByText("Former collaborator");
    expect(badge.getAttribute("title")).toBe(DELETED_USER_TOOLTIP);
    expect(screen.getByText("Deleted user")).toBeTruthy();
  });

  it("shows no warning for an active assignee", () => {
    renderLabel({ id: "u1", name: "Alice", status: "active", imageUrl: null });
    expect(screen.queryByText("Former collaborator")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });
});

describe("TaskAssigneeField", () => {
  it("shows the read-only label for a viewer", () => {
    render(
      <TooltipProvider>
        <TaskAssigneeField
          directory={directory({
            canAssign: false,
            candidates: [{ userId: "me", name: "Me", role: "viewer" }],
          })}
          assignee={{ id: "u1", name: "Alice", status: "active", imageUrl: null }}
          completed={false}
          readOnly
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("keeps the picker read-only when the project is unshared", () => {
    render(
      <TooltipProvider>
        <TaskAssigneeField
          directory={directory({
            shared: false,
            canAssign: false,
            candidates: [],
            identities: [],
          })}
          assignee={null}
          completed={false}
          readOnly={false}
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Unassigned")).toBeTruthy();
  });

  it("updates the warning from directory status without fetching", () => {
    const props = {
      assignee: { id: "u1", name: "Alice", status: "active" as const, imageUrl: null },
      completed: false,
      readOnly: false,
      onAssign: vi.fn(),
    };
    const { rerender } = render(
      <TooltipProvider>
        <TaskAssigneeField
          {...props}
          directory={directory({
            identities: [
              { userId: "me", name: "Me", status: "active", imageUrl: null },
              { userId: "u1", name: "Alice", status: "former", imageUrl: null },
            ],
          })}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Former collaborator")).toBeTruthy();

    rerender(
      <TooltipProvider>
        <TaskAssigneeField
          {...props}
          directory={directory({
            candidates: [
              { userId: "me", name: "Me", role: "owner" },
              { userId: "u1", name: "Alice", role: "editor" },
            ],
            identities: [
              { userId: "me", name: "Me", status: "active", imageUrl: null },
              { userId: "u1", name: "Alice", status: "active", imageUrl: null },
            ],
          })}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByText("Former collaborator")).toBeNull();
  });
});
