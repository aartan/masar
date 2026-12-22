import { expect, test } from "@playwright/test";

import {
  createBoard,
  deleteBoard,
  saveNoteDocument,
  uniqueName,
} from "./helpers";

function paragraph(id: string, text: string) {
  return {
    id,
    type: "paragraph",
    props: {
      textColor: "default",
      backgroundColor: "default",
      textAlignment: "left",
    },
    content: [{ type: "text", text, styles: {} }],
  };
}

const CURSOR_DOCUMENT = JSON.stringify([
  paragraph("line-1", "First line of the note"),
  paragraph("line-2", "Second line with more words"),
  paragraph("line-3", "Third line here"),
  paragraph("line-4", "Fourth line here"),
]);

test.describe("note cursor behaviour", () => {
  test("positions the caret from clicks across the whole note canvas", async ({
    page,
  }) => {
    const noteName = uniqueName("E2E Note Cursor");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;
      await saveNoteDocument(page.request, boardId, CURSOR_DOCUMENT);

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      const canvas = page.locator('.masar-note [data-note-editable="true"]');
      const content = page.locator(".masar-note-content");
      await expect(editor).toBeVisible();
      await expect(canvas).toBeVisible();

      await expect(editor).toHaveCSS("cursor", "text");
      await expect(canvas).toHaveCSS("cursor", "text");
      await expect(content).toHaveCSS("cursor", "text");

      const lines = editor.locator('[data-content-type="paragraph"]');
      await expect(lines).toHaveCount(4);

      const third = await lines.nth(2).boundingBox();
      if (!third) throw new Error("Could not measure the third line");
      await page.mouse.click(third.x + 25, third.y + third.height / 2);
      await page.keyboard.type("X");
      await expect(lines.nth(2)).toContainText("X");

      const editorBox = await editor.boundingBox();
      if (!editorBox) throw new Error("Could not measure the editor");
      await page.mouse.click(
        editorBox.x + editorBox.width / 2,
        editorBox.y + editorBox.height - 30,
      );
      await page.keyboard.type("END");
      // BlockNote turns a click on the trailing block into a new paragraph
      // at the end of the document, so the text lands on its own line.
      await expect(lines.nth(3)).toHaveText("Fourth line here");
      await expect(lines.nth(4)).toHaveText("END");

      // Clicks in the column's side padding also place the caret there, even
      // when the editor is not focused yet.
      await page.getByRole("heading", { level: 1, name: noteName }).click();
      const contentBox = await content.boundingBox();
      const second = await lines.nth(1).boundingBox();
      if (!contentBox || !second) {
        throw new Error("Could not measure the note content");
      }
      await page.mouse.click(contentBox.x + 2, second.y + second.height / 2);
      await page.keyboard.type("START");
      await expect(lines.nth(1)).toContainText(
        "STARTSecond line with more words",
      );
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("opens an existing note without focusing or scrolling to the end", async ({
    page,
  }) => {
    const noteName = uniqueName("E2E Note Open");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;
      const content = JSON.stringify(
        Array.from({ length: 40 }, (_, index) =>
          paragraph(`line-${index}`, `Paragraph ${index + 1}`),
        ),
      );
      await saveNoteDocument(page.request, boardId, content);

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await expect(
        editor.locator('[data-content-type="paragraph"]'),
      ).toHaveCount(40);

      const state = await page.evaluate(() => {
        const scroll = document.querySelector(
          ".masar-note-content",
        )?.parentElement;
        return {
          focused: Boolean(document.activeElement?.closest(".bn-editor")),
          scrollTop: scroll?.scrollTop ?? -1,
        };
      });
      expect(state.focused).toBe(false);
      expect(state.scrollTop).toBe(0);

      await editor
        .locator('[data-content-type="paragraph"]')
        .first()
        .click();
      await page.keyboard.type("TOP");
      // The click lands after the text, so typing appends to that line.
      await expect(
        editor.locator('[data-content-type="paragraph"]').first(),
      ).toContainText("Paragraph 1TOP");
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("saves immediately with Cmd/Ctrl+S instead of opening the browser dialog", async ({
    page,
  }) => {
    const noteName = uniqueName("E2E Note Save");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;
      await saveNoteDocument(page.request, boardId, CURSOR_DOCUMENT);

      await page.clock.install();
      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      // With time paused the autosave debounce can never fire, so only the
      // shortcut can send the save.
      await page.clock.pauseAt(Date.now() + 60_000);
      await editor.locator('[data-content-type="paragraph"]').first().click();
      await page.keyboard.type("!");

      const saveRequest = page.waitForRequest(
        (request) =>
          request.method() === "PUT" &&
          request.url().endsWith(`/api/boards/${boardId}/document`),
      );
      await page.keyboard.press("Control+s");
      await saveRequest;
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
