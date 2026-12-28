import { describe, expect, it } from "vitest";

import {
  planNotificationRoute,
  type NotificationNavigationInput,
} from "@/lib/notification-navigation";

const baseInput: NotificationNavigationInput = {
  hasSpaceTarget: true,
  spaceAvailable: true,
  boardId: "board-1",
  taskId: null,
  commentId: null,
  projectId: "project-1",
  projectAvailable: true,
  projectMember: true,
};

describe("planNotificationRoute", () => {
  it("navigates to the space with a task deep-link when available", () => {
    expect(planNotificationRoute({ ...baseInput, taskId: "task-1" })).toEqual({
      kind: "space",
      boardId: "board-1",
      taskId: "task-1",
    });
  });

  it("navigates to the space for whiteboard/note comments", () => {
    expect(planNotificationRoute(baseInput)).toEqual({ kind: "space", boardId: "board-1" });
  });

  it("carries the comment target next to the task deep-link", () => {
    expect(
      planNotificationRoute({ ...baseInput, taskId: "task-1", commentId: "comment-1" }),
    ).toEqual({
      kind: "space",
      boardId: "board-1",
      taskId: "task-1",
      commentId: "comment-1",
    });
  });

  it("carries the comment target for a note or whiteboard space", () => {
    expect(planNotificationRoute({ ...baseInput, commentId: "comment-2" })).toEqual({
      kind: "space",
      boardId: "board-1",
      commentId: "comment-2",
    });
  });

  it("drops the comment target when the space cannot be resolved", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        spaceAvailable: false,
        boardId: null,
        taskId: "task-1",
        commentId: "comment-3",
      }),
    ).toEqual({ kind: "project", projectId: "project-1" });
  });

  it("falls back to the project page when the space is not local yet", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        spaceAvailable: false,
        boardId: null,
        taskId: "task-1",
      }),
    ).toEqual({ kind: "project", projectId: "project-1" });
  });

  it("reports still-syncing for a member whose project has not downloaded", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        spaceAvailable: false,
        boardId: null,
        projectAvailable: false,
      }),
    ).toEqual({ kind: "none", reason: "syncing" });
  });

  it("reports unavailable for deleted or revoked content", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        spaceAvailable: false,
        boardId: null,
        projectAvailable: false,
        projectMember: false,
      }),
    ).toEqual({ kind: "none", reason: "unavailable" });
  });

  it("reports unavailable for membership events without a local project", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        hasSpaceTarget: false,
        spaceAvailable: false,
        boardId: null,
        projectAvailable: false,
        projectMember: false,
      }),
    ).toEqual({ kind: "none", reason: "unavailable" });
  });

  it("never navigates with a board id the workspace does not hold", () => {
    expect(
      planNotificationRoute({
        ...baseInput,
        spaceAvailable: false,
        boardId: null,
        taskId: "task-1",
        projectId: null,
        projectAvailable: false,
        projectMember: false,
      }),
    ).toEqual({ kind: "none", reason: "unavailable" });
  });
});
