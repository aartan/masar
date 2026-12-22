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

test.describe("command palette and keyboard shortcuts", () => {
  test("opens shortcuts with ?, ignores typing, and opens from the sidebar", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    await installDesktopBridge(page);

    await page.goto("/");
    const sidebar = page.locator("aside").first();
    await expect(sidebar).toBeVisible();

    const paletteInput = page.getByRole("textbox", {
      name: "Search tasks and spaces",
    });
    const shortcutsDialog = page.getByRole("dialog", {
      name: "Keyboard shortcuts",
    });

    await page.keyboard.press("Control+k");
    await expect(paletteInput).toBeVisible();
    await expect(paletteInput).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(paletteInput).toHaveCount(0);

    await page.keyboard.press("?");
    await expect(shortcutsDialog).toBeVisible();
    await expect(
      shortcutsDialog.getByText("Search tasks and spaces"),
    ).toBeVisible();
    await expect(
      shortcutsDialog.getByText("Create a task on the current space"),
    ).toBeVisible();
    await expect(
      shortcutsDialog.getByText("Show this shortcut guide"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toHaveCount(0);

    await sidebar.getByRole("button", { name: /^Search/ }).click();
    await expect(paletteInput).toBeVisible();
    await expect(paletteInput).toBeFocused();
    await page.keyboard.type("?");
    await expect(paletteInput).toHaveValue("?");
    await expect(shortcutsDialog).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(paletteInput).toHaveCount(0);

    await sidebar
      .getByRole("button", { name: "Account menu", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Keyboard shortcuts", exact: true })
      .click();
    await expect(shortcutsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("navigates search results with arrow keys and Enter", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const prefix = uniqueName("E2E Palette");
    const boardName = `${prefix} space`;
    const taskTitle = `${prefix} task`;
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, boardId);
      const todo = detail.columns.find((column) => column.name === "To Do");
      if (!todo) throw new Error("Missing To Do column");
      const task = await createTask(page.request, boardId, {
        columnId: todo.id,
        title: taskTitle,
      });

      await page.goto("/");
      const paletteInput = page.getByRole("textbox", {
        name: "Search tasks and spaces",
      });

      await page.keyboard.press("Control+k");
      await expect(paletteInput).toBeVisible();
      await expect(paletteInput).toBeFocused();
      await paletteInput.fill(prefix);

      const taskOption = page
        .getByRole("option")
        .filter({ hasText: taskTitle });
      const boardOption = page
        .getByRole("option")
        .filter({ hasText: boardName })
        .filter({ hasNotText: taskTitle });
      await expect(boardOption).toBeVisible();
      await expect(taskOption).toBeVisible();
      await expect(boardOption).toHaveAttribute("aria-selected", "true");
      await expect(paletteInput).toHaveAttribute(
        "aria-activedescendant",
        "palette-item-0",
      );

      await page.keyboard.press("ArrowUp");
      await expect(taskOption).toHaveAttribute("aria-selected", "true");
      await expect(boardOption).toHaveAttribute("aria-selected", "false");
      await expect(paletteInput).toHaveAttribute(
        "aria-activedescendant",
        "palette-item-1",
      );

      await page.keyboard.press("ArrowDown");
      await expect(boardOption).toHaveAttribute("aria-selected", "true");
      await expect(taskOption).toHaveAttribute("aria-selected", "false");
      await page.keyboard.press("Enter");

      await expect(paletteInput).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/boards/${boardId}$`));
      await expect(
        page.getByRole("heading", { name: boardName, exact: true }),
      ).toBeVisible();

      await page.keyboard.press("Control+k");
      await expect(paletteInput).toBeVisible();
      await expect(paletteInput).toHaveValue("");
      await paletteInput.fill(prefix);
      await expect(boardOption).toBeVisible();
      await expect(taskOption).toBeVisible();

      await page.keyboard.press("ArrowDown");
      await expect(taskOption).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");

      await expect(paletteInput).toHaveCount(0);
      await expect(page).toHaveURL(
        new RegExp(`/boards/${boardId}\\?task=${task.id}$`),
      );
      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();
      await expect(
        sheet.getByRole("textbox", { name: "Task title" }),
      ).toHaveValue(taskTitle);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
