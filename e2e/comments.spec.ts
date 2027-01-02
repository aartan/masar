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
  test("threads replies in a dedicated panel, edits, soft-deletes the root and hard-deletes replies", async ({
    page,
  }) => {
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

      // Root comment.
      await sheet.getByPlaceholder("Leave a comment…").fill("First comment");
      await sheet.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(sheet.getByText("First comment", { exact: true })).toBeVisible();

      // Reply opens the dedicated thread panel with the root as context.
      await sheet.getByRole("button", { name: "Reply" }).click();
      const thread = page.getByRole("dialog", { name: "Thread" });
      await expect(thread).toBeVisible();
      await expect(thread.getByText("First comment", { exact: true })).toBeVisible();
      await thread.getByRole("textbox", { name: "Reply in thread" }).fill("A reply");
      await thread.getByRole("button", { name: "Post" }).click();
      const replyRowFor = (body: string) =>
        thread.locator("[data-comment-id]").filter({ hasText: body });
      await expect(replyRowFor("A reply")).toBeVisible();
      // One-level threads: replies have no per-reply Reply action.
      await expect(thread.getByRole("button", { name: "Reply" })).toHaveCount(0);

      const composer = thread.getByRole("textbox", { name: "Reply in thread" });
      await composer.fill("Second reply");
      await thread.getByRole("button", { name: "Post" }).click();
      await expect(replyRowFor("Second reply")).toBeVisible();
      await expect(sheet.getByRole("heading", { name: /Comments 3/ })).toBeVisible();

      // Back returns to the main conversation with its preview.
      await thread.getByRole("button", { name: "Back to comments" }).click();
      await expect(thread).toHaveCount(0);
      const preview = sheet.getByRole("button", { name: /Open thread: 2 replies/ });
      await expect(preview).toBeVisible();
      await expect(preview).toContainText("Second reply");

      // Edit the root; it updates the main list and the thread context.
      const parentRow = sheet
        .getByText("First comment", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await parentRow.getByRole("button", { name: "Edit comment" }).click();
      const editor = sheet.getByRole("textbox", { name: "Edit comment body" });
      await editor.fill("Edited comment");
      await sheet.getByRole("button", { name: "Save" }).click();
      await expect(sheet.getByText("Edited comment", { exact: true })).toBeVisible();
      await expect(sheet.getByText("First comment", { exact: true })).toHaveCount(0);
      await expect(sheet.getByText("Edited", { exact: true })).toBeVisible();

      // Opening the preview shows the edited root and chronological replies.
      await preview.click();
      await expect(thread.getByText("Edited comment", { exact: true })).toBeVisible();
      await expect(replyRowFor("A reply")).toBeVisible();
      await expect(replyRowFor("Second reply")).toBeVisible();

      // Delete one reply; the preview count updates.
      const firstReplyRow = replyRowFor("A reply");
      await firstReplyRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(replyRowFor("A reply")).toHaveCount(0);
      await thread.getByRole("button", { name: "Back to comments" }).click();
      await expect(sheet.getByRole("button", { name: /Open thread: 1 reply/ })).toBeVisible();

      // Soft-delete the root: placeholder remains the thread entry point.
      const editedRow = sheet
        .getByText("Edited comment", { exact: true })
        .locator("xpath=ancestor::div[1]");
      await editedRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(sheet.getByText("This comment was deleted.", { exact: true })).toBeVisible();
      const placeholderPreview = sheet.getByRole("button", { name: /Open thread: 1 reply/ });
      await expect(placeholderPreview).toBeVisible();

      // Existing replies stay readable; deleted roots accept no new replies.
      await placeholderPreview.click();
      await expect(replyRowFor("Second reply")).toBeVisible();
      await expect(thread.getByRole("textbox", { name: "Reply in thread" })).toHaveCount(0);
      await expect(thread.getByText("Replies are closed for this deleted comment.")).toBeVisible();

      // Deleting the last reply removes the preview but keeps the root.
      const lastReplyRow = replyRowFor("Second reply");
      await lastReplyRow.getByRole("button", { name: "Delete comment" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
      await expect(replyRowFor("Second reply")).toHaveCount(0);
      await thread.getByRole("button", { name: "Back to comments" }).click();
      await expect(sheet.getByText("This comment was deleted.", { exact: true })).toBeVisible();
      await expect(sheet.getByRole("button", { name: /Open thread/ })).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
