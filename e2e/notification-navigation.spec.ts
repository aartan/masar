import { expect, test } from "@playwright/test";

import {
  createBoard,
  createProject,
  createTask,
  deleteProject,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

/**
 * Notification click-through: a notification resolves its destination through
 * the local workspace, navigates deterministically, opens the right surface
 * (task sheet / comments panel) and scrolls to + highlights the exact comment
 * or reply. Fallbacks (target missing locally) keep working.
 */
test.describe("notification navigation", () => {
  async function mockCollaboration(page: import("@playwright/test").Page, projectId: string) {
    await page.route("**/api/collaboration/status", (route) =>
      route.fulfill({ json: { enabled: true } }),
    );
    await page.route("**/api/shared-projects", (route) =>
      route.fulfill({
        json: { projectIds: [projectId], pendingProjects: [], roles: [] },
      }),
    );
    await page.route("**/api/invites", (route) => route.fulfill({ json: { invites: [] } }));
  }

  async function mockNotifications(
    page: import("@playwright/test").Page,
    notifications: unknown[],
  ) {
    await page.route("**/api/notifications", (route) => route.fulfill({ json: { notifications } }));
    await page.route("**/api/notifications/*/read", (route) =>
      route.fulfill({ json: { ok: true } }),
    );
    await page.route("**/api/notifications/read-all", (route) =>
      route.fulfill({ json: { ok: true } }),
    );
  }

  test("opens the task sheet, scrolls to and highlights the comment", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Nav project"));
    const board = await createBoard(request, uniqueName("Nav board"), {
      projectId: project.id,
    });
    const detail = await getBoardDetail(request, board.id);
    const task = await createTask(request, board.id, {
      columnId: detail.columns[0]!.id,
      title: uniqueName("Nav task"),
    });
    const created = await request.post(`/api/tasks/${task.id}/comments`, {
      data: { body: "Hello from a collaborator" },
    });
    const commentId = (await created.json()).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-1",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "task",
          entityId: task.id,
          commentId,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your task in/).click();

      // Deterministic destination: the board URL carries task + comment ids.
      await expect(page).toHaveURL(
        new RegExp(`/boards/${board.id}\\?task=${task.id}&comment=${commentId}`),
      );
      // The task sheet opened with the comment highlighted inside it.
      await expect(page.getByRole("dialog").getByText(task.title)).toBeVisible();
      await expect(
        page.locator(`[data-comment-id="${commentId}"] .comment-target-highlight`),
      ).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("reply notifications land on the actual reply row", async ({ page, request }) => {
    const project = await createProject(request, uniqueName("Reply project"));
    const board = await createBoard(request, uniqueName("Reply board"), {
      projectId: project.id,
    });
    const detail = await getBoardDetail(request, board.id);
    const task = await createTask(request, board.id, {
      columnId: detail.columns[0]!.id,
      title: uniqueName("Reply task"),
    });
    const parent = (
      await (
        await request.post(`/api/tasks/${task.id}/comments`, { data: { body: "Root" } })
      ).json()
    ).comment.id as string;
    const reply = (
      await (
        await request.post(`/api/tasks/${task.id}/comments`, {
          data: { body: "A reply to root", parentId: parent },
        })
      ).json()
    ).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-2",
          type: "reply",
          actorName: "Bob",
          projectId: project.id,
          projectName: project.name,
          entityType: "task",
          entityId: task.id,
          commentId: reply,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/replied in a thread you’re part of in/).click();

      await expect(
        page.getByRole("dialog", { name: "Task details" }).getByText(task.title),
      ).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Thread" })).toBeVisible();
      const replyRow = page.locator(`[data-comment-id="${reply}"]`);
      await expect(replyRow.getByText("A reply to root")).toBeVisible();
      await expect(replyRow.locator(".comment-target-highlight")).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("note comment notifications open the comments panel and highlight the comment", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Note nav project"));
    const note = await createBoard(request, uniqueName("Note nav"), {
      projectId: project.id,
      type: "note",
    });
    const created = await request.post(`/api/boards/${note.id}/comments`, {
      data: { body: "Note thread comment" },
    });
    const commentId = (await created.json()).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-3",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "note",
          entityId: note.id,
          commentId,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${note.id}`);

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your space in/).click();

      // The comments panel opened on arrival, scrolled to the comment.
      await expect(page).toHaveURL(new RegExp(`/boards/${note.id}\\?comment=${commentId}`));
      const panel = page.getByRole("complementary", { name: "Comments" });
      await expect(panel).toBeVisible();
      await expect(panel.getByText("Note thread comment")).toBeVisible();
      await expect(
        panel.locator(`[data-comment-id="${commentId}"] .comment-target-highlight`),
      ).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("normal task opening never re-scrolls to a consumed comment target", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Reopen project"));
    const board = await createBoard(request, uniqueName("Reopen board"), {
      projectId: project.id,
    });
    const detail = await getBoardDetail(request, board.id);
    const task = await createTask(request, board.id, {
      columnId: detail.columns[0]!.id,
      title: uniqueName("Reopen task"),
    });
    const created = await request.post(`/api/tasks/${task.id}/comments`, {
      data: { body: "Deep-linked comment" },
    });
    const commentId = (await created.json()).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-5",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "task",
          entityId: task.id,
          commentId,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto(`/boards/${board.id}`);

      // Deep-link: the sheet opens with the comment highlighted.
      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your task in/).click();
      await expect(page.locator(".comment-target-highlight")).toBeVisible();

      // Close the sheet and reopen the same task normally: the consumed
      // target must be cleared — no highlight, no scroll.
      await page.getByRole("button", { name: "Close task details" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.locator(`[data-task-id="${task.id}"]`).click();
      await expect(page.getByRole("dialog").getByText(task.title)).toBeVisible();
      await expect(page.locator(".comment-target-highlight")).toHaveCount(0);
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("note comment notifications open the comments panel when navigating from elsewhere", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Note elsewhere project"));
    const note = await createBoard(request, uniqueName("Note elsewhere"), {
      projectId: project.id,
      type: "note",
    });
    const created = await request.post(`/api/boards/${note.id}/comments`, {
      data: { body: "Note thread comment" },
    });
    const commentId = (await created.json()).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-6",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "note",
          entityId: note.id,
          commentId,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      // Start somewhere else entirely: the panel must open on arrival.
      await page.goto("/");

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your space in/).click();

      await expect(page).toHaveURL(new RegExp(`/boards/${note.id}\\?comment=${commentId}`));
      const panel = page.getByRole("complementary", { name: "Comments" });
      await expect(panel).toBeVisible();
      await expect(panel.getByText("Note thread comment")).toBeVisible();
      await expect(
        panel.locator(`[data-comment-id="${commentId}"] .comment-target-highlight`),
      ).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("whiteboard comment notifications open the comments panel when navigating from elsewhere", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("WB elsewhere project"));
    const whiteboard = await createBoard(request, uniqueName("WB elsewhere"), {
      projectId: project.id,
      type: "whiteboard",
    });
    const created = await request.post(`/api/boards/${whiteboard.id}/comments`, {
      data: { body: "Whiteboard thread comment" },
    });
    const commentId = (await created.json()).comment.id as string;

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-7",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "whiteboard",
          entityId: whiteboard.id,
          commentId,
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      // Start somewhere else entirely: the panel must open on arrival.
      await page.goto("/");

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your space in/).click();

      await expect(page).toHaveURL(new RegExp(`/boards/${whiteboard.id}\\?comment=${commentId}`));
      const panel = page.getByRole("complementary", { name: "Comments" });
      await expect(panel).toBeVisible();
      await expect(panel.getByText("Whiteboard thread comment")).toBeVisible();
      await expect(
        panel.locator(`[data-comment-id="${commentId}"] .comment-target-highlight`),
      ).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });

  test("falls back to the project page when the task is not local yet", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Fallback project"));

    try {
      await mockCollaboration(page, project.id);
      await mockNotifications(page, [
        {
          id: "notif-4",
          type: "comment",
          actorName: "Alice",
          projectId: project.id,
          projectName: project.name,
          entityType: "task",
          entityId: "missing-task",
          commentId: "missing-comment",
          createdAt: new Date().toISOString(),
          read: false,
        },
      ]);
      await installDesktopBridge(page, { syncPhase: "idle" });
      await page.goto("/");

      await page.getByRole("button", { name: /Notifications/ }).click();
      await page.getByText(/commented on your task in/).click();

      // The space cannot be resolved locally: the ladder lands on the
      // project overview instead of a "Space not found" page.
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}`));
      await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible();
    } finally {
      await deleteProject(request, project.id);
    }
  });
});
