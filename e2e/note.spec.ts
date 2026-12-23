import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createBoard,
  createGate,
  deleteBoard,
  dropFiles,
  expectStoredNote,
  mockPremiumImageStorage,
  PNG,
  uniqueName,
} from "./helpers";

async function clickAtHeadingTextEnd(page: Page, heading: Locator): Promise<void> {
  const point = await heading.locator(".bn-inline-content").evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    while (walker.nextNode()) last = walker.currentNode as Text;
    if (!last || last.length === 0) return null;
    const range = document.createRange();
    range.setStart(last, last.length);
    range.collapse(true);
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : null;
    if (!rect) return null;
    return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
  });
  if (!point) throw new Error("Heading has no measurable text end");
  await page.mouse.click(point.x, point.y);
}

test.describe("note workflows", () => {
  test("creates, edits, autosaves, reloads, renames and deletes a note", async ({ page }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Note");
    const noteDescription = uniqueName("E2E Note description");
    let boardId: string | undefined;

    try {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

      // The overview's create button label depends on whether spaces exist.
      await page
        .getByRole("button", {
          name: /Create your first space|Create another space|New space/,
        })
        .first()
        .click();
      await page.getByRole("radio", { name: /Note/ }).click();
      await page.getByLabel("Space name").fill(noteName);
      await page.getByLabel(/Description/).fill(noteDescription);
      await page.getByRole("button", { name: /Create space/ }).click();
      await expect(page).toHaveURL(/\/boards\/[0-9a-f-]+$/);
      boardId = page.url().split("/boards/")[1];

      await expect(page.getByRole("heading", { level: 1, name: noteName })).toBeVisible();
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor.locator('[data-content-type="heading"]').first()).toBeVisible();
      await expect(page.getByText(noteDescription, { exact: true })).toBeVisible();

      // The title placeholder must stay visible even though the editor opens
      // focused.
      const emptyDocumentPlaceholder = editor.locator(".bn-block-content").first();
      await expect
        .poll(() =>
          emptyDocumentPlaceholder.evaluate(
            (element) => getComputedStyle(element, "::after").content,
          ),
        )
        .toContain("Title");

      await expect
        .poll(() =>
          editor.evaluate((element) => {
            const active = document.activeElement;
            return Boolean(active && element.contains(active));
          }),
        )
        .toBe(true);
      await page.keyboard.type("Hello from the note");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await clickAtHeadingTextEnd(page, editor.locator('[data-content-type="heading"]').first());
      await page.keyboard.press("Enter");
      const nextLinePlaceholder = editor.locator(".bn-block-content").last();
      await expect
        .poll(() =>
          nextLinePlaceholder.evaluate((element) => getComputedStyle(element, "::after").content),
        )
        .not.toContain("Title");
      await expect(page.locator(".masar-note .bn-side-menu")).toHaveCount(0);
      const noteContent = page.locator(".masar-note-content");
      await expect(noteContent).toHaveCSS("max-width", "800px");

      const toolbar = page.locator(".masar-note-toolbar-scroll");
      await expect(toolbar).toBeVisible();
      for (const label of [
        "Undo",
        "Redo",
        "Paragraph",
        "Heading 1",
        "Heading 2",
        "Heading 3",
        "Bold",
        "Italic",
        "Underline",
        "Bulleted list",
        "Numbered list",
        "Checklist",
        "Quote",
        "Highlight",
        "Insert link",
        "Insert image",
        "Narrow note width",
        "Standard note width",
        "Wide note width",
        "More formatting",
      ]) {
        await expect(toolbar.getByRole("button", { name: label, exact: true })).toBeVisible();
      }

      const wideWidthButton = toolbar.getByRole("button", {
        name: "Wide note width",
      });
      await expect(wideWidthButton).toHaveText("");
      await expect(wideWidthButton.locator("svg")).toBeVisible();

      await toolbar.getByRole("button", { name: "Narrow note width" }).click();
      await expect(noteContent).toHaveCSS("max-width", "640px");
      await toolbar.getByRole("button", { name: "Standard note width" }).click();
      await expect(noteContent).toHaveCSS("max-width", "800px");
      await toolbar.getByRole("button", { name: "Wide note width" }).click();
      await expect(noteContent).toHaveCSS("max-width", "1040px");

      await page.keyboard.type(" extra");
      await toolbar.getByRole("button", { name: "Undo" }).click();
      await expect(editor).not.toContainText(" extra");
      await toolbar.getByRole("button", { name: "Redo" }).click();
      await expect(editor).toContainText("Hello from the note extra");
      await toolbar.getByRole("button", { name: "Undo" }).click();
      await expect(editor).not.toContainText(" extra");

      await toolbar.getByRole("button", { name: "More formatting" }).click();
      for (const label of [
        "Strikethrough",
        "Inline code",
        "Code block",
        "Divider",
        "Table",
        "Align left",
        "Align center",
        "Align right",
        "Justify",
      ]) {
        await expect(page.getByRole("menuitem", { name: label, exact: true })).toBeVisible();
      }

      await page.getByRole("menuitem", { name: "Divider" }).click();
      await expect(editor.locator('[data-content-type="divider"]').first()).toBeVisible();
      await toolbar.getByRole("button", { name: "More formatting" }).click();
      await page.getByRole("menuitem", { name: "Table" }).click();
      await expect(editor.locator('[data-content-type="table"]').first()).toBeVisible();
      // The menu keeps focus until its exit animation finishes.
      await expect(page.getByRole("menu")).toHaveCount(0);
      await page.keyboard.press("Escape");

      await editor.locator('[data-content-type="heading"]').first().click();
      await expect(toolbar.getByRole("button", { name: "Heading 1", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await clickAtHeadingTextEnd(page, editor.locator('[data-content-type="heading"]').first());
      await page.keyboard.press("Enter");
      await expect(editor.locator('[data-content-type="paragraph"]').first()).toBeVisible();
      await toolbar.getByRole("button", { name: "Checklist" }).click();
      await expect(editor.locator('[data-content-type="checkListItem"]').first()).toBeVisible();
      await toolbar.getByRole("button", { name: "Paragraph" }).click();

      await page.getByRole("button", { name: "Show outline" }).click();

      const outline = page.getByRole("complementary", {
        name: "Note outline",
      });

      await expect(outline).toBeVisible();

      // Debug outline content
      console.log("\n========== NOTE OUTLINE DEBUG ==========");
      console.log("Outline HTML:", await outline.innerHTML());
      console.log("Outline innerText:", await outline.innerText());
      console.log("Outline textContent:", await outline.textContent());
      console.log("Editor innerText:", await editor.innerText());
      console.log("========================================\n");

      await expect(outline).toContainText("Hello from the note");
      await page.getByRole("button", { name: "Close outline" }).click();
      await expect(outline).toHaveCount(0);

      await toolbar.getByRole("button", { name: "Insert link" }).click();
      await page.getByLabel("Link URL").fill("javascript:alert(1)");
      await page.getByRole("button", { name: "Apply" }).click();
      await expect(
        page.getByText("Only https://, http://, mailto: and tel: links are allowed."),
      ).toBeVisible();
      await page.getByLabel("Link URL").fill("example.com");
      await page.getByRole("button", { name: "Apply" }).click();
      await expect(editor.locator('a[href="https://example.com"]')).toBeVisible();
      await expectStoredNote(page.request, boardId, {
        document: expect.stringContaining("https://example.com"),
      });

      await page.reload();
      await expect(page.locator(".masar-note .bn-editor")).toContainText("Hello from the note");
      await expect(page.locator(".masar-note-content")).toHaveCSS("max-width", "1040px");
      await expect(page.getByText(noteDescription, { exact: true })).toBeVisible();

      const renamed = `${noteName} renamed`;
      await page.getByRole("button", { name: "Note settings" }).click();
      const settings = page.getByRole("dialog", { name: "Space settings" });
      await settings.getByRole("textbox", { name: "Name" }).fill(renamed);
      await settings.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("heading", { level: 1, name: renamed })).toBeVisible();

      await page.getByRole("button", { name: "Note settings" }).click();
      await page.getByRole("button", { name: "Delete space…" }).click();
      const confirm = page.getByRole("alertdialog");
      await expect(confirm.getByText(`Delete ${renamed}?`)).toBeVisible();
      await confirm.getByRole("button", { name: "Delete note" }).click();
      await expect(page).toHaveURL("/");
      await expect(page.getByRole("heading", { level: 1, name: renamed })).toHaveCount(0);

      boardId = undefined;
      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("does not open a slash menu in the note editor", async ({ page }) => {
    const noteName = uniqueName("E2E Note Slash");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("/");

      await expect(editor).toContainText("/");
      await expect(page.locator(".bn-suggestion-menu")).toHaveCount(0);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("highlights code blocks by selected language", async ({ page }) => {
    const errors = collectPageErrors(page);
    const noteName = uniqueName("E2E Note Code");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();

      await editor.click();
      const toolbar = page.locator(".masar-note-toolbar");
      await toolbar.getByRole("button", { name: "More formatting" }).click();
      await page.getByRole("menuitem", { name: "Code block" }).click();
      const codeBlock = editor.locator('[data-content-type="codeBlock"]').first();
      await expect(codeBlock).toBeVisible();
      // Focus returns to the editor once the menu has finished closing.
      await expect(page.getByRole("menu")).toHaveCount(0);

      await page.keyboard.type(`const myVariable = 42;
console.log(myVariable);`);
      await codeBlock.locator("select").selectOption("javascript");
      await expect(codeBlock.locator("select")).toHaveValue("javascript");

      // Shiki decorations apply asynchronously.
      const tokens = codeBlock.locator(".shiki");
      await expect(tokens.first()).toBeAttached();
      await expect
        .poll(async () => {
          const colors = await tokens.evaluateAll((spans) =>
            Array.from(new Set(spans.map((span) => getComputedStyle(span).color))),
          );
          return colors.length;
        })
        .toBeGreaterThan(1);

      await expect
        .poll(async () => {
          const colors = await tokens.evaluateAll((spans) => {
            const named = spans.filter((span) => span.textContent?.includes("myVariable"));
            if (named.length < 2) return null;
            return Array.from(new Set(named.map((span) => getComputedStyle(span).color)));
          });
          return colors?.length ?? 0;
        })
        .toBe(1);

      await expect(codeBlock.locator("code")).toHaveJSProperty("spellcheck", false);

      await expectStoredNote(page.request, boardId, {
        document: expect.stringMatching(
          /^(?=[\s\S]*"language":"javascript")(?=[\s\S]*console\.log\(myVariable\);)/,
        ),
      });
      await page.reload();
      const reloadedBlock = page
        .locator('.masar-note .bn-editor [data-content-type="codeBlock"]')
        .first();
      await expect(reloadedBlock.locator("select")).toHaveValue("javascript");
      await expect(reloadedBlock).toContainText("const myVariable = 42;");
      await expect(reloadedBlock).toContainText("console.log(myVariable);");
      await expect(reloadedBlock.locator(".shiki").first()).toBeAttached();
      await expect(reloadedBlock.locator("code")).toHaveJSProperty("spellcheck", false);

      expect(errors).toEqual([]);
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("shows an error for damaged note content without overwriting it", async ({ page }) => {
    const noteName = uniqueName("E2E Damaged Note");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, {
        type: "note",
      });
      boardId = board.id;

      const damaged = await page.request.put(`/api/boards/${boardId}/document`, {
        data: { document: "{broken json" },
      });
      expect(damaged.ok()).toBeTruthy();

      await page.goto(`/boards/${boardId}`);
      await expect(page.getByText("This note could not be read")).toBeVisible();
      // No editor is mounted, so nothing can overwrite the damaged payload.
      await expect(page.locator(".masar-note .bn-editor")).toHaveCount(0);

      const stored = await page.request.get(`/api/boards/${boardId}/document`);
      const body = (await stored.json()) as { document: { document: string } };
      expect(body.document.document).toBe("{broken json");
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("keeps unsaved edits when switching notes before autosave lands", async ({ page }) => {
    const errors = collectPageErrors(page);
    const noteA = uniqueName("E2E Switch A");
    const noteB = uniqueName("E2E Switch B");
    let boardA: string | undefined;
    let boardB: string | undefined;

    try {
      const a = await createBoard(page.request, noteA, { type: "note" });
      const b = await createBoard(page.request, noteB, { type: "note" });
      boardA = a.id;
      boardB = b.id;

      // Hold A's saves until the switch has happened, so the edit cannot have
      // landed before navigating away.
      const saveGate = createGate();
      await page.route(`**/api/boards/${a.id}/document`, async (route) => {
        if (route.request().method() === "PUT") await saveGate.wait;
        await route.continue();
      });

      await page.goto("/");
      await page
        .getByRole("link", { name: new RegExp(noteA) })
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/boards/${a.id}$`));

      const editorA = page.locator(".masar-note .bn-editor");
      await editorA.click();
      await page.keyboard.type("Unsaved work in A");
      await page
        .getByRole("link", { name: new RegExp(noteB) })
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/boards/${b.id}$`));
      await expect(page.locator(".masar-note .bn-editor")).toBeVisible();
      saveGate.release();

      await page
        .getByRole("link", { name: new RegExp(noteA) })
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/boards/${a.id}$`));
      await expect(page.locator(".masar-note .bn-editor")).toContainText("Unsaved work in A");
      await expectStoredNote(page.request, a.id, {
        document: expect.stringContaining("Unsaved work in A"),
      });

      await page.reload();
      await expect(page.locator(".masar-note .bn-editor")).toContainText("Unsaved work in A");

      expect(errors).toEqual([]);
    } finally {
      if (boardA) await deleteBoard(page.request, boardA);
      if (boardB) await deleteBoard(page.request, boardB);
    }
  });

  test("shows upload progress while a note image is stored in cloud storage", async ({ page }) => {
    const noteName = uniqueName("E2E Note Upload Progress");
    let boardId: string | undefined;
    const imageId = "image-e2e-note";

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;

      const uploadGate = createGate();
      await mockPremiumImageStorage(page, imageId, uploadGate.wait);

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("Cloud upload feedback");

      const content = page.locator(".masar-note-content");
      const contentBox = await content.boundingBox();
      const editorBox = await editor.boundingBox();
      if (!contentBox || !editorBox) {
        throw new Error("Could not measure the note surface");
      }

      await dropFiles(page, content, [{ name: "cloud.png", buffer: PNG }], {
        clientX: contentBox.x + 2,
        clientY: editorBox.y + 10,
      });

      await expect(page.getByText(/Uploading 1 image/)).toBeVisible();
      await expect(editor.locator('[data-content-type="image"]')).toHaveCount(1);
      uploadGate.release();
      await expect(editor.locator('[data-content-type="image"] img')).toHaveAttribute(
        "src",
        `/api/images/${imageId}`,
      );
      await expect(page.getByText("Uploaded to cloud storage")).toBeVisible();
      await expectStoredNote(page.request, boardId, {
        document: expect.stringContaining(`/api/images/${imageId}`),
      });

      await page.reload();
      await expect(page.locator('.masar-note .bn-editor [data-content-type="image"]')).toHaveCount(
        1,
      );
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("uploads images dropped anywhere on the note surface", async ({ page }) => {
    const noteName = uniqueName("E2E Note Drop");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("Drop images across the whole note");
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();

      const content = page.locator(".masar-note-content");
      const contentBox = await content.boundingBox();
      const editorBox = await editor.boundingBox();
      if (!contentBox || !editorBox) {
        throw new Error("Could not measure the note surface");
      }

      const dropImage = (point: { clientX: number; clientY: number }, name: string) =>
        dropFiles(page, content, [{ name, buffer: PNG }], point);

      // Both drop points are outside BlockNote's editable element.
      await dropImage({ clientX: contentBox.x + 2, clientY: editorBox.y + 10 }, "left-margin.png");
      await expect(editor.locator('[data-content-type="image"]')).toHaveCount(1);

      const grownContentBox = await content.boundingBox();
      if (!grownContentBox) {
        throw new Error("Could not measure the note content");
      }
      await dropImage(
        {
          clientX: grownContentBox.x + grownContentBox.width / 2,
          clientY: grownContentBox.y + grownContentBox.height + 24,
        },
        "bottom-margin.png",
      );
      await expect(editor.locator('[data-content-type="image"]')).toHaveCount(2);
      await expectStoredNote(page.request, boardId, {
        document: expect.stringMatching(/"type":"image"[\s\S]*"type":"image"/),
      });

      await page.reload();
      await expect(page.locator('.masar-note .bn-editor [data-content-type="image"]')).toHaveCount(
        2,
      );
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });

  test("reports a failed save and persists the edit on retry", async ({ page }) => {
    const noteName = uniqueName("E2E Note Save Failure");
    let boardId: string | undefined;

    try {
      const board = await createBoard(page.request, noteName, { type: "note" });
      boardId = board.id;

      let failSaves = true;
      await page.route(`**/api/boards/${boardId}/document`, async (route) => {
        if (route.request().method() === "PUT" && failSaves) {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Something went wrong." }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto(`/boards/${boardId}`);
      const editor = page.locator(".masar-note .bn-editor");
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type("Survives a failed save");

      const retry = page.getByRole("button", { name: "Couldn’t save — retry" });
      await expect(retry).toBeVisible();
      await expect(page.getByText("Saved", { exact: true })).toHaveCount(0);

      failSaves = false;
      await retry.click();
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await expectStoredNote(page.request, boardId, {
        document: expect.stringContaining("Survives a failed save"),
      });
    } finally {
      if (boardId) await deleteBoard(page.request, boardId);
    }
  });
});
