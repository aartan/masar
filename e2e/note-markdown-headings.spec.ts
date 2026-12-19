import { expect, test } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  deleteBoard,
  uniqueName,
} from "./helpers";

/**
 * Markdown headings must match their rich text equivalents exactly: `#` →
 * H1, `##` → H2, `###` → H3, with identical size, weight, tracking and line
 * height. The rich editor's rendered headings are captured before the switch
 * and the preview's computed styles are compared against them property by
 * property.
 */
test.describe("note markdown heading consistency", () => {
  test("Markdown preview headings match their rich text equivalents", async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Markdown Headings");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${board.id}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();

      // Build one H1, H2 and H3 block through the formatting toolbar.
      const titleBlock = editor.locator('[data-content-type="heading"]').first();
      await titleBlock.click();
      await page.keyboard.type("Heading one");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Heading two");
      await page
        .locator(".masar-note-toolbar")
        .getByRole("button", { name: "Heading 2" })
        .click();
      await page.keyboard.press("Enter");
      await page.keyboard.type("Heading three");
      await page
        .locator(".masar-note-toolbar")
        .getByRole("button", { name: "Heading 3" })
        .click();
      await expect(
        editor.locator('[data-content-type="heading"] > h1'),
      ).toContainText("Heading one");
      await expect(
        editor.locator('[data-content-type="heading"] > h2'),
      ).toContainText("Heading two");
      await expect(
        editor.locator('[data-content-type="heading"] > h3'),
      ).toContainText("Heading three");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      // The source of truth: the rich editor's computed heading styles.
      const richStyles = await editor.evaluate((root) => {
        const pick = (tag: string) => {
          const element = root.querySelector(
            `[data-content-type="heading"] > ${tag}`,
          );
          if (!element) return null;
          const style = getComputedStyle(element);
          return {
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            letterSpacing: style.letterSpacing,
            lineHeight: style.lineHeight,
          };
        };
        return { h1: pick("h1"), h2: pick("h2"), h3: pick("h3") };
      });
      expect(richStyles.h1).not.toBeNull();
      expect(richStyles.h2).not.toBeNull();
      expect(richStyles.h3).not.toBeNull();

      // Switch to Markdown and compare the preview's rendered headings.
      await page.getByRole("button", { name: "Switch to Markdown" }).click();
      const source = page.getByRole("textbox", { name: "Markdown source" });
      await expect(source).toHaveValue(/Heading one/);
      await page.getByRole("button", { name: "Preview" }).click();

      const preview = page.locator(".masar-note-markdown");
      await expect(preview.locator("h1")).toHaveText("Heading one");
      await expect(preview.locator("h2")).toHaveText("Heading two");
      await expect(preview.locator("h3")).toHaveText("Heading three");

      const previewStyles = await preview.evaluate((root) => {
        const pick = (selector: string) => {
          const element = root.querySelector(selector);
          if (!element) return null;
          const style = getComputedStyle(element);
          return {
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            letterSpacing: style.letterSpacing,
            lineHeight: style.lineHeight,
          };
        };
        return {
          h1: pick("h1.masar-note-markdown-heading"),
          h2: pick("h2.masar-note-markdown-heading"),
          h3: pick("h3.masar-note-markdown-heading"),
        };
      });

      expect(previewStyles.h1).toEqual(richStyles.h1);
      expect(previewStyles.h2).toEqual(richStyles.h2);
      expect(previewStyles.h3).toEqual(richStyles.h3);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
