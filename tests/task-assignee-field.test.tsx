// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AssigneeLabel,
  DELETED_USER_TOOLTIP,
  FORMER_COLLABORATOR_TOOLTIP,
  TaskAssigneeField,
} from "@/components/shared/task-assignee";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TaskAssignee } from "@/lib/types";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

function renderLabel(assignee: TaskAssignee | null, completed = false) {
  return render(
    <TooltipProvider>
      <AssigneeLabel assignee={assignee} completed={completed} />
    </TooltipProvider>,
  );
}

beforeEach(() => {
  apiMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("AssigneeLabel", () => {
  it("shows the amber warning and exact tooltip for a former collaborator on an incomplete task", () => {
    renderLabel({ id: "u1", name: "Alice", status: "former" });
    const badge = screen.getByText("Former collaborator");
    expect(badge.getAttribute("title")).toBe(FORMER_COLLABORATOR_TOOLTIP);
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("hides the warning on completed tasks", () => {
    renderLabel({ id: "u1", name: "Alice", status: "former" }, true);
    expect(screen.queryByText("Former collaborator")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("uses the deleted-account tooltip and Deleted user label", () => {
    renderLabel({ id: "u1", name: "Deleted user", status: "deleted" });
    const badge = screen.getByText("Former collaborator");
    expect(badge.getAttribute("title")).toBe(DELETED_USER_TOOLTIP);
    expect(screen.getByText("Deleted user")).toBeTruthy();
  });

  it("shows no warning for an active assignee", () => {
    renderLabel({ id: "u1", name: "Alice", status: "active" });
    expect(screen.queryByText("Former collaborator")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });
});

describe("TaskAssigneeField", () => {
  it("shows the read-only label for a viewer", async () => {
    apiMock.mockResolvedValue({
      shared: true,
      currentUserId: "me",
      canAssign: false,
      candidates: [{ userId: "me", name: "Me", role: "viewer" }],
    });

    render(
      <TooltipProvider>
        <TaskAssigneeField
          projectId="p1"
          assignee={{ id: "u1", name: "Alice", status: "active" }}
          completed={false}
          readOnly
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/assignees"));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Alice")).toBeTruthy();
  });

  it("updates the warning when a refreshed directory shows the assignee left or rejoined", async () => {
    apiMock.mockResolvedValueOnce({
      shared: true,
      currentUserId: "me",
      canAssign: true,
      candidates: [{ userId: "me", name: "Me", role: "owner" }],
      identities: [{ userId: "u1", name: "Alice", status: "former" }],
    });
    const { rerender } = render(
      <TooltipProvider>
        <TaskAssigneeField
          projectId="p1"
          assignee={{ id: "u1", name: "Alice", status: "active" }}
          completed={false}
          readOnly={false}
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );
    await screen.findByText("Former collaborator");

    apiMock.mockResolvedValueOnce({
      shared: true,
      currentUserId: "me",
      canAssign: true,
      candidates: [
        { userId: "me", name: "Me", role: "owner" },
        { userId: "u1", name: "Alice", role: "editor" },
      ],
      identities: [{ userId: "u1", name: "Alice", status: "active" }],
    });
    rerender(
      <TooltipProvider>
        <TaskAssigneeField
          projectId="p1"
          assignee={{ id: "u1", name: "Alice", status: "active" }}
          completed={false}
          readOnly={false}
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("masar:assignees-changed", { detail: { projectId: "p1" } }),
      );
    });
    await waitFor(() => expect(screen.queryByText("Former collaborator")).toBeNull());
  });

  it("keeps the picker read-only when the project is unshared", async () => {
    apiMock.mockResolvedValue({
      shared: false,
      currentUserId: null,
      canAssign: false,
      candidates: [],
    });

    render(
      <TooltipProvider>
        <TaskAssigneeField
          projectId="p1"
          assignee={null}
          completed={false}
          readOnly={false}
          onAssign={vi.fn()}
        />
      </TooltipProvider>,
    );

    await waitFor(() => expect(apiMock).toHaveBeenCalled());
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Unassigned")).toBeTruthy();
  });
});
