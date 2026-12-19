import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  deleteBoard,
  expectStoredNote,
  PNG,
  readStoredNote,
  uniqueName,
} from "./helpers";

test.describe("note markdown mode", () => {
  test("switches to Markdown, edits, previews, persists and switches back", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Markdown");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();

      await editor.click();
      await page.keyboard.type("Hello markdown");
      await expectStoredNote(page.request, board.id, {
        document: expect.stringContaining("Hello markdown"),
      });
      const richDocument = (await readStoredNote(page.request, board.id))
        .document;

      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      const source = page.getByRole("textbox", { name: "Markdown source" });
      await expect(source).toBeVisible();
      await expect(source).toHaveValue(/Hello markdown/);

      const markdown =
        "# Hello markdown\n\n**bold** text and a list:\n\n- one\n- two\n- [x] done";
      await source.fill(markdown);
      await expectStoredNote(page.request, board.id, {
        format: "markdown",
        markdown,
      });

      await page.getByRole("button", { name: "Preview" }).click();
      const preview = page.locator(".masar-note-markdown");
      await expect(preview.locator("h1")).toHaveText("Hello markdown");
      await expect(preview.locator("strong")).toHaveText("bold");
      await expect(preview.locator("ul > li")).toHaveCount(3);

      await page.getByRole("button", { name: "Edit" }).click();
      await expect(source).toHaveValue(markdown);

      await page.reload();
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toHaveValue(markdown);
      // The rich document is never overwritten while in markdown mode.
      expect(await readStoredNote(page.request, board.id)).toMatchObject({
        format: "markdown",
        markdown,
        document: richDocument,
      });

      await page
        .getByRole("button", { name: "Switch to rich text" })
        .click();
      const rich = page.locator(".masar-note .bn-editor");
      await expect(rich).toBeVisible();
      await expect(rich).toContainText("Hello markdown");
      await expect(rich).toContainText("bold");
      await expect(
        rich.locator('[data-content-type="heading"]').first(),
      ).toBeVisible();
      await expect(
        rich.locator('[data-content-type="bulletListItem"]'),
      ).toHaveCount(2);
      await expect(
        rich.locator('[data-content-type="checkListItem"]'),
      ).toHaveCount(1);
      await expectStoredNote(page.request, board.id, {
        format: "rich",
        document: expect.stringContaining("done"),
      });

      await page.reload();
      await expect(page.locator(".masar-note .bn-editor")).toContainText(
        "Hello markdown",
      );
      await expect(page.locator(".masar-note .bn-editor")).toContainText(
        "done",
      );

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("warns before a lossy switch and never converts the stored document", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Markdown Loss");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("Colored text");
      await page.keyboard.press("ControlOrMeta+A");
      await page.getByRole("button", { name: "Highlight" }).click();
      await expectStoredNote(page.request, board.id, {
        document: expect.stringMatching(/"styles":\{[^}]*"backgroundColor"/),
      });
      const richDocument = (await readStoredNote(page.request, board.id))
        .document;

      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Switch to Markdown?")).toBeVisible();
      await expect(dialog.getByText("Highlight colors")).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(page.locator(".masar-note .bn-editor")).toBeVisible();

      // Confirming switches the surface, but the stored rich document stays
      // byte-for-byte the original.
      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      await dialog.getByRole("button", { name: "Switch to Markdown" }).click();
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toBeVisible();

      await expectStoredNote(page.request, board.id, {
        format: "markdown",
        document: richDocument,
      });

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("inserts an image from Markdown mode and previews it", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Markdown Image");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("With an image");
      await expectStoredNote(page.request, board.id, {
        document: expect.stringContaining("With an image"),
      });

      await page.getByRole("button", { name: "Switch to Markdown" }).click();
      const source = page.getByRole("textbox", { name: "Markdown source" });
      await expect(source).toHaveValue(/With an image/);

      await source.evaluate((element) => {
        const textarea = element as HTMLTextAreaElement;
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      });
      await page
        .locator('.masar-note input[type="file"][aria-label="Choose an image"]')
        .setInputFiles({
          name: "markdown-image.png",
          mimeType: "image/png",
          buffer: PNG,
        });

      await expect(source).toHaveValue(
        /With an image\n!\[markdown-image\.png\]\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/,
      );
      await expectStoredNote(page.request, board.id, {
        markdown: expect.stringContaining("![markdown-image.png](data:image/png;base64,"),
      });

      await page.getByRole("button", { name: "Preview" }).click();
      const preview = page.locator(".masar-note-markdown");
      const image = preview.locator("img");
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute("src", /^data:image\/png;base64,/);

      await page.reload();
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toHaveValue(/!\[markdown-image\.png\]\(data:image\/png;base64,/);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("opens existing rich notes untouched and with no markdown conversion", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Markdown Compat");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("Plain rich content");
      await expectStoredNote(page.request, board.id, {
        document: expect.stringContaining("Plain rich content"),
      });

      await page.reload();
      await expect(page.locator(".masar-note .bn-editor")).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toHaveCount(0);
      await expect(page.locator(".masar-note .bn-editor")).toContainText(
        "Plain rich content",
      );

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
