import { describe, expect, it } from "vitest";

import {
  composeVisibleNotifications,
  groupNotificationsByDay,
  type NotificationRow,
} from "@/lib/notification-list";

function remoteRow(id: string, overrides: Partial<NotificationRow> = {}): NotificationRow {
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
    ...overrides,
  };
}

const invite = (id: string, projectId: string) => ({
  id,
  projectId,
  projectName: "Team Alpha",
  inviterName: "Alice",
});

describe("composeVisibleNotifications", () => {
  it("synthesizes rows for invitations the remote list does not cover", () => {
    const rows = composeVisibleNotifications(
      [remoteRow("n-1")],
      [invite("inv-1", "p2")],
      new Set(),
    );
    expect(rows.map((row) => row.id)).toEqual(["invite:inv-1", "n-1"]);
    const synthetic = rows[0]!;
    expect(synthetic.synthetic).toBe(true);
    expect(synthetic.read).toBe(false);
    expect(synthetic.inviteId).toBe("inv-1");
    expect(synthetic.type).toBe("invite");
  });

  it("suppresses synthesis when a remote invite row covers the project", () => {
    const remoteInvite = remoteRow("inv-notif-1", {
      type: "invite",
      projectId: "p2",
      entityType: null,
      entityId: null,
      commentId: null,
      boardName: null,
      commentPreview: null,
    });
    const rows = composeVisibleNotifications([remoteInvite], [invite("inv-1", "p2")], new Set());
    expect(rows.map((row) => row.id)).toEqual(["inv-notif-1"]);
  });

  it("hides invitations whose identity was dismissed", () => {
    const rows = composeVisibleNotifications(
      [remoteRow("n-1")],
      [invite("inv-1", "p2")],
      new Set(["inv-1"]),
    );
    expect(rows.map((row) => row.id)).toEqual(["n-1"]);
  });

  it("shows a brand-new invitation for a project with an older dismissed invitation", () => {
    const rows = composeVisibleNotifications(
      [remoteRow("n-1")],
      [invite("inv-2", "p2")],
      new Set(["inv-1"]),
    );
    expect(rows.map((row) => row.id)).toEqual(["invite:inv-2", "n-1"]);
  });

  it("keeps remote rows ordered behind the synthesized rows", () => {
    const rows = composeVisibleNotifications(
      [remoteRow("n-1"), remoteRow("n-2")],
      [invite("inv-1", "p2")],
      new Set(),
    );
    expect(rows.map((row) => row.id)).toEqual(["invite:inv-1", "n-1", "n-2"]);
  });
});

describe("groupNotificationsByDay", () => {
  it("groups by day label and preserves insertion order", () => {
    const today = new Date().toISOString();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const groups = groupNotificationsByDay([
      remoteRow("n-1", { createdAt: today }),
      remoteRow("n-2", { createdAt: yesterday }),
      remoteRow("n-3", { createdAt: today }),
    ]);
    expect(groups.map(([label]) => label)).toEqual(["Today", "Yesterday"]);
    expect(groups[0]![1].map((row) => row.id)).toEqual(["n-1", "n-3"]);
    expect(groups[1]![1].map((row) => row.id)).toEqual(["n-2"]);
  });
});
