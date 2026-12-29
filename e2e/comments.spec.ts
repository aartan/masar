import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createTask,
  deleteBoard,
  getBoardDetail,
  uniqueName,
} from "./helpers";

test.describe("comment threads", () => {
  test("replies, edits, soft-deletes a parent and hard-deletes a reply", async ({ page }) => {
    const errors = collectPageErrors(page);
    const boardName = uniqueName("Comment board");
    const taskTitle = uniqueName("Threaded task");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, boardName);
      boardId = board.id;
      const detail = await getBoardDetail(page.request, board.id);
      await createTask(page.request, board.id, {
        columnId: detail.columns[0]!.id,
        title: taskTitle,
      });

      await page.goto(`/boards/${board.id}`);
      await page.getByRole("button", { name: `Open task: ${taskTitle}` }).click();

      const sheet = page.getByRole("dialog", { name: "Task details" });
      await expect(sheet).toBeVisible();

      // Parent comment.
      await sheet.getByPlaceholder("Leave a comment…").fill("First comment");
      await sheet.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(sheet.getByText("First comment", { exact: true })).toBeVisible();

      const parentRow = sheet
        .getByText("First comment", { exact: true })
        .locator("xpath=ancestor::div[1]");

      // Threaded reply.
      await parentRow.getByRole("button", { name: "Reply" }).click();
      await parentRow.getByPlaceholder(/^Reply to .+…$/).fill("A reply");
      await parentRow.getByRole("button", { name: "Post" }).click();
      await expect(sheet.getByText("A reply", { exact: true })).toBeVisible();
      await expect(sheet.getByRole("heading", { name: /Comments 2/ })).toBeVisible();

      // Nested reply: a reply to the reply (threads are unbounded in depth).
      const nestedParentRow = sheet
        .getByText("A reply", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await nestedParentRow.getByRole("button", { name: "Reply" }).click();
      await nestedParentRow.getByPlaceholder(/^Reply to .+…$/).fill("Nested reply");
      await nestedParentRow.getByRole("button", { name: "Post" }).click();
      await expect(sheet.getByText("Nested reply", { exact: true })).toBeVisible();
      await expect(sheet.getByRole("heading", { name: /Comments 3/ })).toBeVisible();

      // Edit the parent.
      await parentRow.getByRole("button", { name: "Edit comment" }).click();
      const editor = sheet.getByRole("textbox", { name: "Edit comment body" });
      await editor.fill("Edited comment");
      await sheet.getByRole("button", { name: "Save" }).click();
      await expect(sheet.getByText("Edited comment", { exact: true })).toBeVisible();
      await expect(sheet.getByText("First comment", { exact: true })).toHaveCount(0);

      // Soft-delete the parent: its body becomes a placeholder and the reply
      // survives with its thread context. Deletion asks for confirmation.
      const editedRow = sheet
        .getByText("Edited comment", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await editedRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(sheet.getByText("This comment was deleted.", { exact: true })).toBeVisible();
      await expect(sheet.getByText("A reply", { exact: true })).toBeVisible();

      // Hard-delete the nested reply (a leaf: it disappears).
      const nestedRow = sheet
        .getByText("Nested reply", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await nestedRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(sheet.getByText("Nested reply", { exact: true })).toHaveCount(0);

      // Hard-delete the reply.
      const replyRow = sheet
        .getByText("A reply", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await replyRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(sheet.getByText("A reply", { exact: true })).toHaveCount(0);
      await expect(sheet.getByText("This comment was deleted.", { exact: true })).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
