import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  columnByName,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  uniqueName,
} from "./helpers";

test.describe("bulk task actions", () => {
  test("moves multiple selected tasks to another column from Kanban and List views", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Bulk column");
    const firstTitle = "Bulk column first";
    const secondTitle = "Bulk column second";
    const thirdTitle = "Bulk column third";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const inProgress = columnByName(detail.columns, "In Progress");
      const done = columnByName(detail.columns, "Done");

      const first = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: firstTitle,
      });
      const second = await createTask(page.request, boardId, {
        columnId: inProgress.id,
        title: secondTitle,
      });
      await createTask(page.request, boardId, { columnId: todo.id, title: thirdTitle });

      await page.goto(`/boards/${boardId}`);
      await expect(page.getByRole("heading", { name: boardName, level: 1 })).toBeVisible();

      await page.getByRole("button", { name: "Select tasks" }).click();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toBeVisible();

      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }),
      ).toBeChecked();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toContainText(
        "2 selected",
      );

      const reorderResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${boardId}/tasks/reorder` &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Move to column" }).click();
      await page.getByRole("menuitem", { name: "Done" }).click();
      const reorderResponse = await reorderResponsePromise;
      expect(reorderResponse.ok()).toBeTruthy();
      const reorderBody = reorderResponse.request().postDataJSON() as {
        columns: Array<{ columnId: string; taskIds: string[] }>;
      };
      const doneOrder = reorderBody.columns.find((column) => column.columnId === done.id);
      expect(doneOrder?.taskIds).toEqual([first.id, second.id]);

      await expect(page.getByText("Moved 2 tasks to Done", { exact: true })).toBeVisible();
      const doneRegion = page.getByRole("region", { name: "Done column" });
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Exit selection mode" })).toHaveCount(0);
      await expect(
        doneRegion.getByRole("button", { name: `Open task: ${firstTitle}` }),
      ).toBeVisible();
      await expect(
        doneRegion.getByRole("button", { name: `Open task: ${secondTitle}` }),
      ).toBeVisible();

      // Selection and bulk actions also work in List view.
      await page.getByRole("button", { name: "List", exact: true }).click();
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: "Select all visible tasks" }).click();
      await expect(page.getByRole("checkbox", { name: "Select all visible tasks" })).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${thirdTitle}` }),
      ).toBeChecked();
      await page.getByRole("button", { name: "Clear" }).click();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toContainText(
        "Select tasks",
      );

      await page.getByRole("checkbox", { name: `Select task: ${thirdTitle}` }).click();
      const listReorderPromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${boardId}/tasks/reorder` &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Move to column" }).click();
      await page.getByRole("menuitem", { name: "In Progress" }).click();
      expect((await listReorderPromise).ok()).toBeTruthy();

      await expect(page.getByText("Moved 1 task to In Progress", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${thirdTitle}` })).toBeVisible();
      await page.reload();
      await page.getByRole("button", { name: "Kanban", exact: true }).click();
      await expect(
        page
          .getByRole("region", { name: "In Progress column" })
          .getByRole("button", { name: `Open task: ${thirdTitle}` }),
      ).toBeVisible();

      const persisted = await getBoardDetail(page.request, boardId);
      expect(persisted.tasks.find((task) => task.id === first.id)?.columnId).toBe(done.id);
      expect(persisted.tasks.find((task) => task.id === second.id)?.columnId).toBe(done.id);
      expect(persisted.tasks.find((task) => task.title === thirdTitle)?.columnId).toBe(
        inProgress.id,
      );

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("moves selected tasks to another board and supports manual selection exit with Escape", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const sourceName = uniqueName("Bulk move source");
    const targetName = uniqueName("Bulk move target");
    const firstTitle = "Bulk board first";
    const secondTitle = "Bulk board second";
    const stayTitle = "Bulk board stay";
    let sourceId: string | undefined;
    let targetId: string | undefined;

    try {
      const source = await createBoard(page.request, sourceName);
      sourceId = source.id;
      const target = await createBoard(page.request, targetName);
      targetId = target.id;
      const sourceDetail = await getBoardDetail(page.request, sourceId);
      const todo = columnByName(sourceDetail.columns, "To Do");

      const first = await createTask(page.request, sourceId, {
        columnId: todo.id,
        title: firstTitle,
        priority: "high",
        dueDate: "2030-08-12",
      });
      const second = await createTask(page.request, sourceId, {
        columnId: todo.id,
        title: secondTitle,
      });
      await createTask(page.request, sourceId, { columnId: todo.id, title: stayTitle });

      await page.goto(`/boards/${sourceId}`);
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();

      const moveResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/move" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Move to board" }).click();
      const currentItem = page.getByRole("menuitem").filter({ hasText: sourceName });
      await expect(currentItem).toBeDisabled();
      await page.getByRole("menuitem", { name: "General" }).click();
      await page.getByRole("menuitem").filter({ hasText: targetName }).click();
      const moveResponse = await moveResponsePromise;
      expect(moveResponse.ok()).toBeTruthy();
      const moveBody = moveResponse.request().postDataJSON() as {
        taskIds: string[];
        boardId: string;
      };
      expect(moveBody.boardId).toBe(targetId);
      expect([...moveBody.taskIds].sort()).toEqual([first.id, second.id].sort());

      await expect(page.getByText("2 tasks moved", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Exit selection mode" })).toHaveCount(0);
      await expect(page.getByRole("checkbox", { name: `Select task: ${stayTitle}` })).toHaveCount(
        0,
      );
      await expect(page.getByRole("button", { name: `Open task: ${stayTitle}` })).toBeVisible();

      // Selection mode stays manually opt-in and Escape still exits it.
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${stayTitle}` }).click();
      await expect(page.getByRole("checkbox", { name: `Select task: ${stayTitle}` })).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${stayTitle}` })).toBeVisible();

      await page.goto(`/boards/${targetId}`);
      const targetTodo = page.getByRole("region", { name: "To Do column" });
      await expect(
        targetTodo.getByRole("button", { name: `Open task: ${firstTitle}` }),
      ).toBeVisible();
      await expect(
        targetTodo.getByRole("button", { name: `Open task: ${secondTitle}` }),
      ).toBeVisible();

      await page.reload();
      await expect(
        page
          .getByRole("region", { name: "To Do column" })
          .getByRole("button", { name: `Open task: ${firstTitle}` }),
      ).toBeVisible();

      const targetDetail = await getBoardDetail(page.request, targetId);
      expect(targetDetail.tasks.map((task) => task.title).sort()).toEqual(
        [firstTitle, secondTitle].sort(),
      );

      expect(errors).toEqual([]);
    } finally {
      if (sourceId) await deleteBoard(page.request, sourceId);
      if (targetId) await deleteBoard(page.request, targetId);
    }
  });

  test("deletes selected tasks with confirmation from Kanban and List views", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Bulk delete");
    const firstTitle = "Bulk delete first";
    const secondTitle = "Bulk delete second";
    const keepTitle = "Bulk delete keep";
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      const first = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: firstTitle,
      });
      const second = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: secondTitle,
      });
      await createTask(page.request, boardId, { columnId: todo.id, title: keepTitle });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();

      await page.getByRole("button", { name: "Delete", exact: true }).click();
      let confirm = page.getByRole("alertdialog");
      await expect(confirm.getByRole("heading", { name: "Delete 2 tasks?" })).toBeVisible();
      await expect(confirm).toContainText(
        "The 2 selected tasks and their subtasks and comments will be permanently removed.",
      );
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }),
      ).toBeChecked();

      const deleteResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/delete" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      confirm = page.getByRole("alertdialog");
      await confirm.getByRole("button", { name: "Delete tasks" }).click();
      const deleteResponse = await deleteResponsePromise;
      expect(deleteResponse.ok()).toBeTruthy();
      const deleteBody = deleteResponse.request().postDataJSON() as { taskIds: string[] };
      expect([...deleteBody.taskIds].sort()).toEqual([first.id, second.id].sort());

      await expect(page.getByText("2 tasks deleted", { exact: true })).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Exit selection mode" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${firstTitle}` })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${secondTitle}` })).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Open task: ${keepTitle}` })).toBeVisible();

      const afterKanbanDelete = await getBoardDetail(page.request, boardId);
      expect(afterKanbanDelete.tasks.map((task) => task.title)).toEqual([keepTitle]);

      await page.getByRole("button", { name: "List", exact: true }).click();
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${keepTitle}` }).click();
      const listDeletePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/delete" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      confirm = page.getByRole("alertdialog");
      await expect(confirm.getByRole("heading", { name: "Delete this task?" })).toBeVisible();
      await expect(confirm).toContainText(keepTitle);
      await confirm.getByRole("button", { name: "Delete task" }).click();
      expect((await listDeletePromise).ok()).toBeTruthy();

      await expect(page.getByText("1 task deleted", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Select tasks" })).toHaveCount(0);
      await expect(page.getByText("No tasks yet", { exact: true })).toBeVisible();
      expect((await getBoardDetail(page.request, boardId)).tasks).toEqual([]);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("preserves selection mode and retries after a failed bulk delete", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Bulk delete retry");
    const firstTitle = "Bulk delete retry first";
    const secondTitle = "Bulk delete retry second";
    let boardId: string | undefined;
    let attempts = 0;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = columnByName(detail.columns, "To Do");
      await createTask(page.request, boardId, { columnId: todo.id, title: firstTitle });
      await createTask(page.request, boardId, { columnId: todo.id, title: secondTitle });

      await page.route("**/api/tasks/delete", async (route) => {
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Temporary failure" }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/boards/${boardId}`);
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();

      const failedResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/delete" &&
          response.request().method() === "POST",
      );
      const failedReload = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${boardId}` &&
          response.request().method() === "GET",
      );
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete tasks" }).click();
      expect((await failedResponse).status()).toBe(500);
      await failedReload;

      await expect(page.getByText("Could not delete tasks", { exact: true })).toBeVisible();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expect(page.getByRole("button", { name: "Delete tasks" })).toBeEnabled();
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }),
      ).toBeChecked();
      expect((await getBoardDetail(page.request, boardId)).tasks).toHaveLength(2);

      const retryResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/delete" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete tasks" }).click();
      expect((await retryResponse).ok()).toBeTruthy();

      await expect(page.getByText("2 tasks deleted", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Select tasks" })).toHaveCount(0);
      expect((await getBoardDetail(page.request, boardId)).tasks).toEqual([]);

      expect(errors.filter((message) => !message.includes("status of 500"))).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("preserves selection mode and retries after failed bulk moves", async ({ page }) => {
    const errors = collectPageErrors(page);
    const sourceName = uniqueName("Bulk move retry source");
    const targetName = uniqueName("Bulk move retry target");
    const firstTitle = "Bulk move retry first";
    const secondTitle = "Bulk move retry second";
    let sourceId: string | undefined;
    let targetId: string | undefined;
    let reorderAttempts = 0;
    let boardMoveAttempts = 0;

    try {
      const source = await createBoard(page.request, sourceName);
      sourceId = source.id;
      const target = await createBoard(page.request, targetName);
      targetId = target.id;
      const detail = await getBoardDetail(page.request, sourceId);
      const todo = columnByName(detail.columns, "To Do");

      await createTask(page.request, sourceId, { columnId: todo.id, title: firstTitle });
      await createTask(page.request, sourceId, { columnId: todo.id, title: secondTitle });

      await page.route(`**/api/boards/${sourceId}/tasks/reorder`, async (route) => {
        reorderAttempts += 1;
        if (reorderAttempts === 1) {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Temporary reorder failure" }),
          });
          return;
        }
        await route.continue();
      });
      await page.route("**/api/tasks/move", async (route) => {
        boardMoveAttempts += 1;
        if (boardMoveAttempts === 1) {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Temporary move failure" }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/boards/${sourceId}`);
      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();

      const failedReorder = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${sourceId}/tasks/reorder` &&
          response.request().method() === "POST",
      );
      const failedReorderReload = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${sourceId}` &&
          response.request().method() === "GET",
      );
      await page.getByRole("button", { name: "Move to column" }).click();
      await page.getByRole("menuitem", { name: "Done" }).click();
      expect((await failedReorder).status()).toBe(500);
      await failedReorderReload;

      await expect(page.getByText("Could not move tasks", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }),
      ).toBeChecked();
      const todoRegion = page.getByRole("region", { name: "To Do column" });
      await expect(
        todoRegion.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeVisible();

      const retryReorder = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${sourceId}/tasks/reorder` &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Move to column" }).click();
      await page.getByRole("menuitem", { name: "Done" }).click();
      expect((await retryReorder).ok()).toBeTruthy();
      await expect(page.getByText("Moved 2 tasks to Done", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);

      await page.getByRole("button", { name: "Select tasks" }).click();
      await page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }).click();
      await page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }).click();

      const failedBoardMove = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/move" &&
          response.request().method() === "POST",
      );
      const failedBoardMoveReload = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/boards/${sourceId}` &&
          response.request().method() === "GET",
      );
      await page.getByRole("button", { name: "Move to board" }).click();
      await page.getByRole("menuitem", { name: "General" }).click();
      await page.getByRole("menuitem").filter({ hasText: targetName }).click();
      expect((await failedBoardMove).status()).toBe(500);
      await failedBoardMoveReload;

      await expect(page.getByText("Could not move tasks", { exact: true }).last()).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${firstTitle}` }),
      ).toBeChecked();
      await expect(
        page.getByRole("checkbox", { name: `Select task: ${secondTitle}` }),
      ).toBeChecked();
      expect((await getBoardDetail(page.request, sourceId)).tasks).toHaveLength(2);

      const retryBoardMove = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/tasks/move" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Move to board" }).click();
      await page.getByRole("menuitem", { name: "General" }).click();
      await page.getByRole("menuitem").filter({ hasText: targetName }).click();
      expect((await retryBoardMove).ok()).toBeTruthy();

      await expect(page.getByText("2 tasks moved", { exact: true })).toBeVisible();
      await expect(page.getByRole("toolbar", { name: "Bulk task actions" })).toHaveCount(0);
      await expect(page.getByRole("checkbox", { name: `Select task: ${firstTitle}` })).toHaveCount(
        0,
      );
      expect((await getBoardDetail(page.request, sourceId)).tasks).toEqual([]);
      expect((await getBoardDetail(page.request, targetId)).tasks).toHaveLength(2);

      expect(errors.filter((message) => !message.includes("status of 500"))).toEqual([]);
    } finally {
      if (sourceId) await deleteBoard(page.request, sourceId);
      if (targetId) await deleteBoard(page.request, targetId);
    }
  });
});
