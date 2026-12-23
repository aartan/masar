import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import {
  createBoard,
  createProject,
  createTask,
  deleteProject,
  getBoardDetail,
  installDesktopBridge,
} from "./helpers";

interface BackupDocument {
  format: string;
  version: number;
  exportedAt: string;
  workspace: {
    projects: Array<{ id: string; name: string }>;
    boards: Array<{ id: string; name: string }>;
    tasks: Array<{ id: string; title: string }>;
  };
}

/**
 * The browser preview has no desktop bridge, so these flows exercise the real
 * local API (`/api/backup/export`, `/api/backup/restore`) end to end.
 */
test.describe("backup & restore (local workspace)", () => {
  test("exports the workspace as a versioned backup file", async ({ page, request }) => {
    const project = await createProject(request, "Backup Alpha");
    const board = await createBoard(request, "Board One", { projectId: project.id });
    const { columns } = await getBoardDetail(request, board.id);
    const task = await createTask(request, board.id, {
      columnId: columns[0]!.id,
      title: "Task One",
    });

    await page.goto("/account");
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export workspace" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^masar-backup-\d{4}-\d{2}-\d{2}\.json$/);

    const path = await download.path();
    expect(path).toBeTruthy();
    const backup = JSON.parse(readFileSync(path!, "utf8")) as BackupDocument;

    expect(backup.format).toBe("masar-backup");
    expect(backup.version).toBe(1);
    expect(backup.workspace.projects.map((row) => row.id)).toContain(project.id);
    expect(backup.workspace.boards.map((row) => row.id)).toContain(board.id);
    expect(backup.workspace.tasks.map((row) => row.id)).toContain(task.id);
  });

  test("restores a backup with a typed confirmation and preserves ids", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, "Restore Me");
    const board = await createBoard(request, "Doomed Board", { projectId: project.id });
    const { columns } = await getBoardDetail(request, board.id);
    const task = await createTask(request, board.id, {
      columnId: columns[0]!.id,
      title: "Doomed Task",
    });

    // Capture a backup, then delete everything.
    await page.goto("/account");
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export workspace" }).click();
    const download = await downloadPromise;
    const backupText = readFileSync((await download.path())!, "utf8");

    await deleteProject(request, project.id);
    const emptied = await request.get("/api/projects");
    const emptiedBody = (await emptied.json()) as { projects: Array<{ id: string }> };
    expect(emptiedBody.projects.map((row) => row.id)).not.toContain(project.id);

    // The confirmation stays disabled until the exact phrase is typed.
    await page.locator('input[type="file"]').setInputFiles({
      name: "masar-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(backupText, "utf8"),
    });
    await expect(page.getByText("masar-backup.json")).toBeVisible();
    await expect(page.getByText("Restore replaces your current workspace.")).toBeVisible();

    const restoreButton = page.getByRole("button", { name: "Restore workspace" });
    await expect(restoreButton).toBeDisabled();
    await page.locator("#restore-confirmation").fill("RESTORE");
    await expect(restoreButton).toBeEnabled();
    await restoreButton.click();

    await expect(page).toHaveURL(/\/account\?restored=1|\/account$/);
    await expect(page.getByText("Your workspace was restored from the backup.")).toBeVisible();

    // The restored entities keep their original ids and relationships.
    const projects = (await (await request.get("/api/projects")).json()) as {
      projects: Array<{ id: string }>;
    };
    expect(projects.projects.map((row) => row.id)).toContain(project.id);

    const boards = (await (await request.get("/api/boards")).json()) as {
      boards: Array<{ id: string }>;
    };
    expect(boards.boards.map((row) => row.id)).toContain(board.id);

    const detail = (await (await request.get(`/api/boards/${board.id}`)).json()) as {
      board: { tasks: Array<{ id: string }> };
    };
    expect(detail.board.tasks.map((row) => row.id)).toContain(task.id);
  });

  test("rejects an invalid backup file and leaves the workspace untouched", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, "Survivor");

    await page.goto("/account");
    await page.locator('input[type="file"]').setInputFiles({
      name: "not-a-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from("this is not json", "utf8"),
    });
    await expect(page.getByRole("alert")).toContainText("This file is not a valid Masar backup.");

    const projects = (await (await request.get("/api/projects")).json()) as {
      projects: Array<{ id: string }>;
    };
    expect(projects.projects.map((row) => row.id)).toContain(project.id);
  });
});

/**
 * Signed-in desktop flow: the renderer drives the Electron bridge instead of
 * touching files directly.
 */
test.describe("backup & restore (premium bridge)", () => {
  test("inspects a backup, shows the summary and restores through the bridge", async ({ page }) => {
    await installDesktopBridge(page, {
      premiumStatus: {
        connected: true,
        user: { id: "user-ada", name: "Ada Lovelace", email: "ada@example.test" },
        entitlement: {
          entitled: true,
          reason: "active",
          status: "active",
          currentPeriodEnd: null,
          trialEnd: null,
          cancelAtPeriodEnd: false,
        },
        subscription: null,
        billingConfigured: true,
        error: null,
      },
    });

    const summary = {
      projects: 2,
      folders: 1,
      boards: 5,
      columns: 20,
      labels: 4,
      tasks: 33,
      taskLabels: 3,
      subtasks: 8,
      comments: 6,
      taskImages: 1,
      whiteboards: 2,
      notes: 1,
    };
    await page.addInitScript(
      ({ inspection, restoreSummary }) => {
        const testWindow = window as unknown as {
          masarDesktop?: {
            inspectBackup: () => Promise<unknown>;
            restoreBackup: (handle: string) => Promise<unknown>;
          };
          __restoreCalls?: Array<{ handle: string }>;
        };
        const calls: Array<{ handle: string }> = [];
        testWindow.__restoreCalls = calls;
        testWindow.masarDesktop!.inspectBackup = async () => inspection;
        testWindow.masarDesktop!.restoreBackup = async (handle: string) => {
          calls.push({ handle });
          return { mode: "online", summary: restoreSummary, cleanupWarning: null };
        };
      },
      {
        inspection: {
          canceled: false,
          handle: "backup-handle-1",
          fileName: "masar-backup-2026-12-01.json",
          exportedAt: "2026-12-01T09:30:00.000Z",
          summary,
        },
        restoreSummary: summary,
      },
    );

    await page.goto("/account");
    await page.getByRole("button", { name: "Restore from backup…" }).click();
    await expect(page.getByText("masar-backup-2026-12-01.json")).toBeVisible();
    await expect(page.locator("dt", { hasText: "Projects" })).toBeVisible();
    await expect(
      page.getByText("Your cloud workspace and this device's synced copy will be overwritten"),
    ).toBeVisible();

    const restoreButton = page.getByRole("button", { name: "Restore workspace" });
    await expect(restoreButton).toBeDisabled();
    await page.locator("#restore-confirmation").fill("RESTORE");
    await restoreButton.click();

    const calls = await page.evaluate(
      () => (window as unknown as { __restoreCalls?: Array<{ handle: string }> }).__restoreCalls,
    );
    expect(calls).toEqual([{ handle: "backup-handle-1" }]);
  });

  test("export goes through the bridge save dialog", async ({ page }) => {
    await installDesktopBridge(page, {
      premiumStatus: {
        connected: false,
        user: null,
        entitlement: null,
        subscription: null,
        billingConfigured: false,
        error: null,
      },
    });
    await page.addInitScript(() => {
      const testWindow = window as unknown as {
        masarDesktop?: { exportBackup: () => Promise<unknown> };
        __exportCalls?: number;
      };
      testWindow.__exportCalls = 0;
      testWindow.masarDesktop!.exportBackup = async () => {
        testWindow.__exportCalls = (testWindow.__exportCalls ?? 0) + 1;
        return { canceled: false, filePath: "/tmp/masar-backup.json", bytes: 1234 };
      };
    });

    await page.goto("/account");
    await page.getByRole("button", { name: "Export workspace" }).click();
    await expect(page.getByText("Workspace backup saved")).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { __exportCalls?: number }).__exportCalls),
    ).toBe(1);
  });
});
