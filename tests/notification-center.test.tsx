// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationCenter } from "@/components/layout/notification-center";

const { apiMock, useSharedProjectsMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  useSharedProjectsMock: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock("@/lib/use-shared-projects", () => ({
  useSharedProjects: (...args: unknown[]) => useSharedProjectsMock(...args),
}));

vi.mock("@/lib/use-sync-refresh", () => ({
  useOnSyncComplete: () => undefined,
}));

vi.mock("@/lib/use-membership-refresh", () => ({
  refreshMembershipForNotification: vi.fn(),
}));

function remoteRow(id: string) {
  return {
    id,
    type: "comment",
    actorName: "Alice",
    projectId: "p1",
    projectName: "Shared",
    entityType: "task",
    entityId: "t-1",
    commentId: "c-1",
    boardName: "Board",
    commentPreview: "hello",
    createdAt: "2026-06-01T12:00:00.000Z",
    read: false,
  };
}

beforeEach(() => {
  apiMock.mockReset();
  useSharedProjectsMock.mockReset();
  useSharedProjectsMock.mockReturnValue({
    enabled: true,
    sharedProjectIds: new Set(["p1"]),
    invites: [
      {
        id: "inv-1",
        projectId: "p2",
        projectName: "Team Alpha",
        email: "you@example.test",
        role: "editor",
        inviterName: "Alice",
        expiresAt: null,
      },
    ],
    refresh: vi.fn(),
  });
  apiMock.mockImplementation(async (path: string) => {
    if (path === "/api/notifications") {
      return { notifications: [remoteRow("n-1")], dismissedInviteIds: [] };
    }
    return { ok: true };
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCenter() {
  return render(
    <MemoryRouter>
      <NotificationCenter collapsed />
    </MemoryRouter>,
  );
}

describe("NotificationCenter", () => {
  it("counts synthesized invitation rows in the unread badge", async () => {
    renderCenter();
    // One unread remote row plus one pending invitation.
    await screen.findByTitle("Notifications (2 unread)");
  });

  it("dismisses a synthesized invitation row by its invitation identity", async () => {
    renderCenter();
    const trigger = await screen.findByTitle("Notifications (2 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    const dismissButtons = await screen.findAllByRole("button", { name: "Dismiss notification" });
    expect(dismissButtons).toHaveLength(2);
    // The synthesized row is first.
    fireEvent.click(dismissButtons[0]!);

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/notifications/invite:inv-1/dismiss",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ inviteId: "inv-1" }),
        }),
      ),
    );
    // The synthesized row is suppressed; only the remote unread remains.
    await screen.findByTitle("Notifications (1 unread)");
  });

  it("marks exactly the visible remote rows read", async () => {
    renderCenter();
    const trigger = await screen.findByTitle("Notifications (2 unread)");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/notifications/read-all",
        expect.objectContaining({
          method: "POST",
          // The synthesized invitation row is not part of the remote read set.
          body: JSON.stringify({ ids: ["n-1"] }),
        }),
      ),
    );
  });
});
