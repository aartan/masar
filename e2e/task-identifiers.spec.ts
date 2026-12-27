import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

test.describe("task identifiers", () => {
  test("hides the identifier on cards, shows it in the detail sheet, and resolves it via search and API", async ({
    page,
  }) => {
    await installDesktopBridge(page);
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Identifier board");
    const taskTitle = uniqueName("Identified task");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      const task = await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: taskTitle,
      });

      const taskResponse = await page.request.get(`/api/tasks/${task.id}`);
      expect(taskResponse.ok()).toBeTruthy();
      const { task: fetched } = (await taskResponse.json()) as { task: { code: string } };
      const code = fetched.code;
      expect(code).toMatch(/^MAS-[0-9A-HJKMNP-TV-Z]{6}$/);

      // API resolution is tolerant of case and separators, and 404s unknown codes.
      const resolved = await page.request.get(
        `/api/tasks/by-code/${encodeURIComponent(code.toLowerCase())}`,
      );
      expect(resolved.ok()).toBeTruthy();
      const resolvedBody = (await resolved.json()) as { task: { id: string; code: string } };
      expect(resolvedBody.task.id).toBe(task.id);
      expect(resolvedBody.task.code).toBe(code);

      const missing = await page.request.get("/api/tasks/by-code/MAS-ZZZZZZ");
      expect(missing.status()).toBe(404);

      await page.goto(`/boards/${board.id}`);
      const card = page.getByRole("button", { name: `Open task: ${taskTitle}` });
      await expect(card).toBeVisible();
      // The identifier is not shown on board cards; it lives in the task detail sheet.
      await expect(card.getByText(code, { exact: true })).toHaveCount(0);

      await card.click();
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();
      const copyButton = sheet.getByRole("button", { name: `Copy task identifier ${code}` });
      await expect(copyButton).toBeVisible();
      await expect(copyButton).toContainText(code);
      await page.getByRole("button", { name: "Close task details" }).click();

      // Search resolves the identifier from the command palette and opens the task.
      await page.keyboard.press("Control+k");
      const paletteInput = page.getByRole("textbox", { name: "Search tasks and spaces" });
      await expect(paletteInput).toBeVisible();
      await paletteInput.fill(code);
      const option = page.getByRole("option").filter({ hasText: taskTitle });
      await expect(option).toBeVisible();
      await expect(option).toContainText(code);
      await page.keyboard.press("Enter");

      await expect(page).toHaveURL(new RegExp(`/boards/${board.id}\\?task=${task.id}$`));
      const reopened = page.getByRole("dialog", { name: "Task details" });
      await expect(reopened).toBeVisible();
      await expect(reopened.getByText(code)).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
