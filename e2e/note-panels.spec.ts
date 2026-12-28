import { expect, test } from "@playwright/test";

import { createBoard, createProject, deleteProject, uniqueName } from "./helpers";

/**
 * The comments drawer and the outline panel share the right edge of a note.
 * They must be mutually exclusive: opening one closes the other, and the
 * active panel must switch immediately (no hidden panel intercepting clicks).
 */
test.describe("note side panels", () => {
  test("switches between comments and outline as mutually exclusive panels", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, uniqueName("Panels project"));
    const board = await createBoard(request, uniqueName("Panel note"), {
      projectId: project.id,
      type: "note",
    });

    try {
      await page.goto(`/boards/${board.id}`);
      const comments = page.getByRole("complementary", { name: "Comments" });
      const outline = page.getByRole("complementary", { name: "Note outline" });

      // Open comments first.
      await page.getByRole("button", { name: "Show comments" }).click();
      await expect(comments).toBeVisible();
      await expect(page.getByRole("button", { name: "Hide comments" })).toBeVisible();

      // Opening the outline must close the comments panel.
      await page.getByRole("button", { name: "Show outline" }).click();
      await expect(outline).toBeVisible();
      await expect(comments).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Show comments" })).toBeVisible();

      // And opening comments again must close the outline.
      await page.getByRole("button", { name: "Show comments" }).click();
      await expect(comments).toBeVisible();
      await expect(outline).toHaveCount(0);

      // Closing the comments panel leaves both closed.
      await page.getByRole("button", { name: "Close comments" }).click();
      await expect(comments).toHaveCount(0);
      await expect(outline).toHaveCount(0);

      // The outline's own close control still works on its own.
      await page.getByRole("button", { name: "Show outline" }).click();
      await expect(outline).toBeVisible();
      await page.getByRole("button", { name: "Close outline" }).click();
      await expect(outline).toHaveCount(0);
    } finally {
      // The shared e2e database persists across specs: leave no rows behind.
      await deleteProject(request, project.id);
    }
  });
});
