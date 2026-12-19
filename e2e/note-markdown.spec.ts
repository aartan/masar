import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  deleteBoard,
  uniqueName,
} from "./helpers";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=",
  "base64",
);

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

      // Write rich content into the empty title block.
      await editor.click();
      await page.keyboard.type("Hello markdown");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // Capture the rich document as stored before the switch.
      const before = await page.request.get(`/api/boards/${board.id}/document`);
      const beforeBody = (await before.json()) as {
        document: { document: string };
      };
      const richDocument = beforeBody.document.document;

      // Switch to Markdown: the editor is replaced by the raw source,
      // initialised from the existing content.
      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      const source = page.getByRole("textbox", { name: "Markdown source" });
      await expect(source).toBeVisible();
      await expect(source).toHaveValue(/Hello markdown/);

      // Edit the raw markdown source.
      const markdown =
        "# Hello markdown\n\n**bold** text and a list:\n\n- one\n- two\n- [x] done";
      await source.fill(markdown);
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // The preview renders the markdown cleanly.
      await page.getByRole("button", { name: "Preview" }).click();
      const preview = page.locator(".masar-note-markdown");
      await expect(preview.locator("h1")).toHaveText("Hello markdown");
      await expect(preview.locator("strong")).toHaveText("bold");
      await expect(preview.locator("ul > li")).toHaveCount(3);

      // Switching back to Edit preserves the raw source exactly, and the
      // view toggle never triggers a save.
      await page.getByRole("button", { name: "Edit" }).click();
      await expect(source).toHaveValue(markdown);
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // The mode, format and source all persist across a reload.
      await page.reload({ waitUntil: "networkidle" });
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toHaveValue(markdown);

      const stored = await page.request.get(
        `/api/boards/${board.id}/document`,
      );
      const body = (await stored.json()) as {
        document: { document: string; format: string; markdown: string | null };
      };
      expect(body.document.format).toBe("markdown");
      expect(body.document.markdown).toBe(markdown);
      // The rich document was never overwritten while in markdown mode.
      expect(body.document.document).toBe(richDocument);

      // Switch back to rich text: the source is imported into the editor.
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
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // And the rich import is what persists from now on.
      await page.reload({ waitUntil: "networkidle" });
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
      await page.keyboard.press("Control+A");
      await page.getByRole("button", { name: "Highlight" }).click();
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      const before = await page.request.get(`/api/boards/${board.id}/document`);
      const beforeBody = (await before.json()) as {
        document: { document: string };
      };
      const richDocument = beforeBody.document.document;
      expect(richDocument).toContain("backgroundColor");

      // The switch is refused by default: the dialog lists the loss and the
      // editor keeps running in rich mode on cancel.
      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Switch to Markdown?")).toBeVisible();
      await expect(dialog.getByText("Highlight colors")).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(page.locator(".masar-note .bn-editor")).toBeVisible();

      // Confirming switches the surface, but the stored rich document is
      // still byte-for-byte the original.
      await page
        .getByRole("button", { name: "Switch to Markdown" })
        .click();
      await dialog.getByRole("button", { name: "Switch to Markdown" }).click();
      await expect(
        page.getByRole("textbox", { name: "Markdown source" }),
      ).toBeVisible();

      const after = await page.request.get(`/api/boards/${board.id}/document`);
      const afterBody = (await after.json()) as {
        document: { document: string; format: string };
      };
      expect(afterBody.document.format).toBe("markdown");
      expect(afterBody.document.document).toBe(richDocument);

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
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      await page.getByRole("button", { name: "Switch to Markdown" }).click();
      const source = page.getByRole("textbox", { name: "Markdown source" });
      await expect(source).toHaveValue(/With an image/);

      // Place the caret at the end, then pick a PNG through the markdown
      // toolbar's image input.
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

      // The reference lands in the raw source and saves through autosave.
      await expect(source).toHaveValue(
        /With an image\n!\[markdown-image\.png\]\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/,
      );
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // The preview renders the image from the same source.
      await page.getByRole("button", { name: "Preview" }).click();
      const preview = page.locator(".masar-note-markdown");
      const image = preview.locator("img");
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute("src", /^data:image\/png;base64,/);

      // The source and the image persist across a reload.
      await page.reload({ waitUntil: "networkidle" });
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
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // Reload: the note stays in the rich editor, never auto-converted.
      await page.reload({ waitUntil: "networkidle" });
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
