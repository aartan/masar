import { readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import {
  createBoard,
  createProject,
  createTask,
  deleteProject,
  getBoardDetail,
  installDesktopBridge,
} from "./helpers";

const RESTORE_SUMMARY = {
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

async function restoreWithTypedConfirmation(
  page: Page,
  request: APIRequestContext,
  project: { id: string },
): Promise<void> {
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
  await expect(page.getByText("Your workspace was restored from the export.")).toBeVisible();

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
}

test.describe("backup & restore (local workspace)", () => {
  test("exports the workspace as a versioned backup file", async ({ page, request }) => {
    const project = await createProject(request, "Backup Alpha");
    try {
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
    } finally {
      // Keep the shared E2E database clean for later specs (sidebar and
      // calendar assert exact workspace contents).
      await deleteProject(request, project.id);
    }
  });

  test("restores a backup with a typed confirmation and preserves ids", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, "Restore Me");
    try {
      await restoreWithTypedConfirmation(page, request, project);
    } finally {
      // The restore brings the project back; remove it so later specs see an
      // exact workspace.
      await deleteProject(request, project.id);
    }
  });

  test("rejects an invalid backup file and leaves the workspace untouched", async ({
    page,
    request,
  }) => {
    const project = await createProject(request, "Survivor");
    try {
      await page.goto("/account");
      await page.locator('input[type="file"]').setInputFiles({
        name: "not-a-backup.json",
        mimeType: "application/json",
        buffer: Buffer.from("this is not json", "utf8"),
      });
      await expect(page.getByRole("alert")).toContainText("This file is not a valid Masar export.");

      const projects = (await (await request.get("/api/projects")).json()) as {
        projects: Array<{ id: string }>;
      };
      expect(projects.projects.map((row) => row.id)).toContain(project.id);
    } finally {
      await deleteProject(request, project.id);
    }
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

    const summary = RESTORE_SUMMARY;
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
    await page.getByRole("button", { name: "Restore workspace…" }).click();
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
    await expect(page.getByText("Workspace export saved")).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { __exportCalls?: number }).__exportCalls),
    ).toBe(1);
  });
});

test.describe("restore recovery (local workspace)", () => {
  test("keeps the automatic recovery copy behind the scenes and out of the UI", async ({
    page,
    request,
  }) => {
    const original = await createProject(request, "Backup Original");
    const exportResponse = await request.get("/api/backup/export");
    expect(exportResponse.ok()).toBeTruthy();
    const backup = (await exportResponse.json()) as unknown;

    await deleteProject(request, original.id);
    const replacement = await createProject(request, "Replacement State");

    await page.goto("/account");
    await page.locator('input[type="file"]').setInputFiles({
      name: "masar-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup), "utf8"),
    });
    await page.locator("#restore-confirmation").fill("RESTORE");
    await page.getByRole("button", { name: "Restore workspace" }).click();

    await expect(page).toHaveURL(/\/account\?restored=1|\/account$/);
    await expect(page.getByText("Your workspace was restored from the export.")).toBeVisible();

    const afterRestore = (await (await request.get("/api/projects")).json()) as {
      projects: Array<{ id: string }>;
    };
    const ids = afterRestore.projects.map((row) => row.id);
    expect(ids).toContain(original.id);
    expect(ids).not.toContain(replacement.id);

    // Manual recovery is not part of the UI anymore: no recovery section and
    // no "Restore previous workspace" button are rendered.
    await expect(page.getByText("Recovery copy available")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore previous workspace" })).toHaveCount(0);

    // The automatic mechanism still works end to end behind the scenes: the
    // local API recorded the pre-restore snapshot and can restore it on demand.
    const infoResponse = await request.get("/api/backup/recovery");
    expect(infoResponse.ok()).toBeTruthy();
    const info = (await infoResponse.json()) as { available: boolean };
    expect(info.available).toBe(true);

    const recoverResponse = await request.post("/api/backup/recover");
    expect(recoverResponse.ok()).toBeTruthy();

    const afterRecovery = (await (await request.get("/api/projects")).json()) as {
      projects: Array<{ id: string }>;
    };
    const recoveredIds = afterRecovery.projects.map((row) => row.id);
    expect(recoveredIds).toContain(replacement.id);
    expect(recoveredIds).not.toContain(original.id);

    // Leave the shared E2E database clean for later specs.
    await deleteProject(request, replacement.id);
  });
});

test.describe("restore recovery warning (premium bridge)", () => {
  test("offers restore-previous when the cloud restored but the local copy failed", async ({
    page,
  }) => {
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
    await page.addInitScript(
      ({ summary }) => {
        const testWindow = window as unknown as {
          masarDesktop?: {
            inspectBackup: () => Promise<unknown>;
            restoreBackup: (handle: string) => Promise<unknown>;
            recoverWorkspace: () => Promise<unknown>;
          };
          __recoverCalls?: number;
        };
        testWindow.__recoverCalls = 0;
        testWindow.masarDesktop!.inspectBackup = async () => ({
          canceled: false,
          handle: "backup-handle-1",
          fileName: "masar-backup-2026-12-01.json",
          exportedAt: "2026-12-01T09:30:00.000Z",
          summary,
        });
        testWindow.masarDesktop!.restoreBackup = async () => ({
          mode: "online",
          summary,
          cleanupWarning:
            "The cloud workspace was restored, but this device's local copy could not be updated. Restore the previous workspace to undo the cloud restore, or restore the backup again once the issue is resolved.",
          recoveryAction: "restore-previous",
        });
        testWindow.masarDesktop!.recoverWorkspace = async () => {
          testWindow.__recoverCalls = (testWindow.__recoverCalls ?? 0) + 1;
          return { summary, recovered: "cloud" };
        };
      },
      { summary: RESTORE_SUMMARY },
    );

    await page.goto("/account");
    await page.getByRole("button", { name: "Restore workspace…" }).click();
    await page.locator("#restore-confirmation").fill("RESTORE");
    await page.getByRole("button", { name: "Restore workspace" }).click();

    await expect(page.getByRole("alert")).toContainText("local copy could not be updated");
    const recoverButton = page
      .getByRole("alert")
      .getByRole("button", { name: "Restore previous workspace" });
    await expect(recoverButton).toBeVisible();
    await recoverButton.click();

    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __recoverCalls?: number }).__recoverCalls),
      )
      .toBe(1);
    await expect(recoverButton).not.toBeVisible();
  });

  test("offers a retry when the cloud response could not be read", async ({ page }) => {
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
    await page.addInitScript(
      ({ summary }) => {
        const testWindow = window as unknown as {
          masarDesktop?: {
            inspectBackup: () => Promise<unknown>;
            restoreBackup: (handle: string) => Promise<unknown>;
            recoverWorkspace: () => Promise<unknown>;
          };
          __recoverCalls?: number;
        };
        testWindow.__recoverCalls = 0;
        testWindow.masarDesktop!.inspectBackup = async () => ({
          canceled: false,
          handle: "backup-handle-2",
          fileName: "masar-backup-2026-12-01.json",
          exportedAt: "2026-12-01T09:30:00.000Z",
          summary,
        });
        testWindow.masarDesktop!.restoreBackup = async () => ({
          mode: "online",
          summary,
          cleanupWarning:
            "Masar could not read the sync server's response, so the cloud workspace may have been restored. Retry the restore to finish safely.",
          recoveryAction: "retry",
        });
        testWindow.masarDesktop!.recoverWorkspace = async () => {
          testWindow.__recoverCalls = (testWindow.__recoverCalls ?? 0) + 1;
          return { summary, recovered: "cloud" };
        };
      },
      { summary: RESTORE_SUMMARY },
    );

    await page.goto("/account");
    await page.getByRole("button", { name: "Restore workspace…" }).click();
    await page.locator("#restore-confirmation").fill("RESTORE");
    await page.getByRole("button", { name: "Restore workspace" }).click();

    await expect(page.getByRole("alert")).toContainText("could not read the sync server");
    const retryButton = page.getByRole("button", { name: "Retry restore" });
    await expect(retryButton).toBeVisible();
    await retryButton.click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __recoverCalls?: number }).__recoverCalls),
      )
      .toBe(1);
    await expect(retryButton).not.toBeVisible();
  });
});
