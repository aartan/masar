import { expect, test } from "@playwright/test";

import { collectPageErrors, createBoard, deleteBoard, uniqueName } from "./helpers";

test.describe("space comments", () => {
  test("comments on whiteboards and notes in the floating panel", async ({ page }) => {
    const errors = collectPageErrors(page);
    const whiteboardName = uniqueName("Comment whiteboard");
    const noteName = uniqueName("Comment note");
    let whiteboardId: string | undefined;
    let noteId: string | undefined;

    try {
      const whiteboard = await createBoard(page.request, whiteboardName, { type: "whiteboard" });
      whiteboardId = whiteboard.id;
      const note = await createBoard(page.request, noteName, { type: "note" });
      noteId = note.id;

      // Whiteboard comments.
      await page.goto(`/boards/${whiteboard.id}`);
      await expect(page.getByRole("heading", { name: whiteboardName })).toBeVisible();
      await page.getByRole("button", { name: "Show comments" }).click();
      const whiteboardPanel = page.getByRole("complementary", { name: "Comments" });
      await expect(whiteboardPanel).toBeVisible();
      await whiteboardPanel.getByPlaceholder("Leave a comment…").fill("On the canvas");
      await whiteboardPanel.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(whiteboardPanel.getByText("On the canvas", { exact: true })).toBeVisible();

      // One-level thread view lives in the same panel slot.
      await whiteboardPanel.getByRole("button", { name: "Reply" }).click();
      const threadPanel = page.getByRole("complementary", { name: "Thread" });
      await expect(threadPanel).toBeVisible();
      await expect(threadPanel.getByText("On the canvas", { exact: true })).toBeVisible();
      await threadPanel.getByRole("textbox", { name: "Reply in thread" }).fill("Canvas reply");
      await threadPanel.getByRole("button", { name: "Post" }).click();
      await expect(threadPanel.getByText("Canvas reply", { exact: true })).toBeVisible();
      await threadPanel.getByRole("button", { name: "Back to comments" }).click();
      await expect(
        whiteboardPanel.getByRole("button", { name: /Open thread: 1 reply/ }),
      ).toBeVisible();

      // Reopening the panel loads the persisted comment.
      await whiteboardPanel.getByRole("button", { name: "Close comments" }).click();
      await expect(whiteboardPanel).toHaveCount(0);
      await page.getByRole("button", { name: "Show comments" }).click();
      const reopened = page.getByRole("complementary", { name: "Comments" });
      await expect(reopened.getByText("On the canvas", { exact: true })).toBeVisible();

      // Note comments live in their own panel and do not leak across spaces.
      await page.goto(`/boards/${note.id}`);
      await expect(page.getByRole("heading", { name: noteName })).toBeVisible();
      await page.getByRole("button", { name: "Show comments" }).click();
      const notePanel = page.getByRole("complementary", { name: "Comments" });
      await expect(notePanel).toBeVisible();
      await expect(notePanel.getByText("On the canvas", { exact: true })).toHaveCount(0);
      await notePanel.getByPlaceholder("Leave a comment…").fill("On the note");
      await notePanel.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(notePanel.getByText("On the note", { exact: true })).toBeVisible();

      expect(errors).toEqual([]);
    } finally {
      if (whiteboardId) await deleteBoard(page.request, whiteboardId);
      if (noteId) await deleteBoard(page.request, noteId);
    }
  });
});
