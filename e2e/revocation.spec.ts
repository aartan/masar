import { expect, test } from "@playwright/test";

import {
  createBoard,
  createProject,
  deleteProject,
  emitSyncStatus,
  getBoardDetail,
  installDesktopBridge,
  uniqueName,
} from "./helpers";

/**
 * Revocation must also close the view that is already open: the board freezes,
 * a clear notice explains what happened, and acknowledgement returns to the
 * overview. The server remains the authority — this gate is the UI half.
 */
test.describe("revoked access while a board is open", () => {
  test("freezes editing, explains, and returns to the overview on acknowledgement", async ({
    page,
    request,
  }) => {
    await installDesktopBridge(page, {});
    const project = await createProject(request, uniqueName("Shared project"));
    const board = await createBoard(request, uniqueName("Shared board"), {
      projectId: project.id,
    });
    const detail = await getBoardDetail(request, board.id);
    const column = detail.columns[0]!;

    await page.goto(`/boards/${board.id}`);
    const addTask = page.getByRole("button", { name: `Add task to ${column.name}` });
    await expect(addTask).toBeVisible();

    // The sync cycle completes carrying the revoked project id — exactly what
    // the engine broadcasts after applying revocation tombstones.
    await emitSyncStatus(page, "syncing");
    await emitSyncStatus(page, "idle", { revokedProjectIds: [project.id] });

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Access removed");
    await expect(dialog).toContainText(project.name);

    // Editing is frozen behind the notice.
    await expect(addTask).toHaveCount(0);

    await dialog.getByRole("button", { name: "Back to overview" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL("/");

    // The shared e2e database persists across specs: leave no rows behind.
    await deleteProject(request, project.id);
  });
});
