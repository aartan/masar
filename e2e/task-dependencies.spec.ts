import { expect, test, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

async function createDependency(
  page: Page,
  taskId: string,
  dependsOnTaskId: string,
): Promise<void> {
  const response = await page.request.post(`/api/tasks/${taskId}/dependencies`, {
    data: { dependsOnTaskId },
  });
  expect(response.ok(), `Dependency creation failed with ${response.status()}`).toBeTruthy();
}

test.describe("task dependencies", () => {
  test("shows a blocked badge that clears when the dependency completes", async ({ page }) => {
    await installDesktopBridge(page);
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Dependency board");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const first = await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "First task",
      });
      const second = await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "Second task",
      });
      await createDependency(page, second.id, first.id);

      await page.goto(`/boards/${board.id}`);
      const secondCard = page.getByRole("button", { name: "Open task: Second task" });
      await expect(secondCard).toBeVisible();
      await expect(secondCard.getByLabel("Blocked, waiting on 1 incomplete task")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Open task: First task" }).getByLabel(/Blocked/),
      ).toHaveCount(0);

      // Complete the dependency through the API, then reload the board.
      const doneColumn = detail.columns.find((column) => column.isDone)!;
      const complete = await page.request.patch(`/api/tasks/${first.id}`, {
        data: { columnId: doneColumn.id },
      });
      expect(complete.ok()).toBeTruthy();
      await page.reload();
      await expect(secondCard).toBeVisible();
      await expect(secondCard.getByLabel(/Blocked/)).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("manages dependencies in the task detail sheet and picker", async ({ page }) => {
    await installDesktopBridge(page);
    const boardName = uniqueName("Dependency sheet board");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "Design the API",
      });
      await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "Implement the API",
      });

      await page.goto(`/boards/${board.id}`);
      await page.getByRole("button", { name: "Open task: Implement the API" }).click();
      await expect(page.getByText("This task can start immediately.")).toBeVisible();

      // Add a dependency through the picker.
      await page.getByRole("button", { name: "Add dependency" }).click();
      await page.getByLabel("Search tasks to depend on").fill("Design");
      const candidate = page.getByRole("button", { name: /Design the API/ });
      await expect(candidate).toBeVisible();
      await candidate.click();

      await expect(page.getByText("This task can start immediately.")).toHaveCount(0);
      const dependsRow = page.getByRole("listitem").filter({ hasText: "Design the API" });
      await expect(dependsRow).toBeVisible();

      // The sheet overlay hides the board from the accessibility tree; close
      // it before asserting the card badge the sheet's update callback set.
      await page.getByRole("button", { name: "Close task details" }).click();
      await expect(
        page
          .getByRole("button", { name: "Open task: Implement the API" })
          .getByLabel("Blocked, waiting on 1 incomplete task"),
      ).toBeVisible();

      // The dependency target also lists this task under "Blocked by".
      await page.getByRole("button", { name: "Open task: Design the API" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "Implement the API" }),
      ).toBeVisible();

      // Remove the edge and confirm the sheet resets.
      await page.getByRole("button", { name: "Close task details" }).click();
      await page.getByRole("button", { name: "Open task: Implement the API" }).click();
      await page.getByRole("button", { name: "Remove dependency on Design the API" }).click();
      await expect(page.getByText("This task can start immediately.")).toBeVisible();
      await page.getByRole("button", { name: "Close task details" }).click();
      await expect(
        page.getByRole("button", { name: "Open task: Implement the API" }).getByLabel(/Blocked/),
      ).toHaveCount(0);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("filters the board to blocked tasks only", async ({ page }) => {
    await installDesktopBridge(page);
    const boardName = uniqueName("Dependency filter board");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const first = await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "Unblocked task",
      });
      const second = await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: "Blocked task",
      });
      await createDependency(page, second.id, first.id);

      await page.goto(`/boards/${board.id}`);
      const unblockedCard = page.getByRole("button", { name: "Open task: Unblocked task" });
      const blockedCard = page.getByRole("button", { name: "Open task: Blocked task" });
      await expect(unblockedCard).toBeVisible();
      await expect(blockedCard).toBeVisible();

      await page.getByRole("button", { name: "Blocked", exact: true }).click();
      await page.getByRole("menuitemcheckbox", { name: "Only blocked tasks" }).click();

      await expect(blockedCard).toBeVisible();
      await expect(unblockedCard).toHaveCount(0);
      await expect(page.getByText("1 of 2")).toBeVisible();

      // Clearing filters restores both tasks.
      await page.getByRole("button", { name: /^Clear \d+$/ }).click();
      await expect(unblockedCard).toBeVisible();
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
