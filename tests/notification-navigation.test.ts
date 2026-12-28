import { describe, expect, it } from "vitest";

import {
  planNotificationRoute,
  type NotificationNavigationInput,
} from "@/lib/notification-navigation";

describe("planNotificationRoute", () => {
  it("navigates to the space with a task deep-link when available", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: true,
      boardId: "board-1",
      taskId: "task-1",
      projectId: "project-1",
      projectAvailable: true,
      projectMember: true,
    };
    expect(planNotificationRoute(input)).toEqual({
      kind: "space",
      boardId: "board-1",
      taskId: "task-1",
    });
  });

  it("navigates to the space for whiteboard/note comments", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: true,
      boardId: "board-1",
      taskId: null,
      projectId: "project-1",
      projectAvailable: true,
      projectMember: true,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "space", boardId: "board-1" });
  });

  it("falls back to the project page when the space is not local yet", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: false,
      boardId: null,
      taskId: "task-1",
      projectId: "project-1",
      projectAvailable: true,
      projectMember: true,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "project", projectId: "project-1" });
  });

  it("reports still-syncing for a member whose project has not downloaded", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: false,
      boardId: null,
      taskId: null,
      projectId: "project-1",
      projectAvailable: false,
      projectMember: true,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "none", reason: "syncing" });
  });

  it("reports unavailable for deleted or revoked content", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: false,
      boardId: null,
      taskId: null,
      projectId: "project-1",
      projectAvailable: false,
      projectMember: false,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "none", reason: "unavailable" });
  });

  it("reports unavailable for membership events without a local project", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: false,
      spaceAvailable: false,
      boardId: null,
      taskId: null,
      projectId: "project-1",
      projectAvailable: false,
      projectMember: false,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "none", reason: "unavailable" });
  });

  it("never navigates with a board id the workspace does not hold", () => {
    const input: NotificationNavigationInput = {
      hasSpaceTarget: true,
      spaceAvailable: false,
      boardId: null,
      taskId: "task-1",
      projectId: null,
      projectAvailable: false,
      projectMember: false,
    };
    expect(planNotificationRoute(input)).toEqual({ kind: "none", reason: "unavailable" });
  });
});
