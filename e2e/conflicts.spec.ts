import { expect, test, type Page } from "@playwright/test";

import { createGate, installDesktopBridge } from "./helpers";

interface ConflictView {
  id: string;
  entityType: "board";
  entityId: string;
  incomingDeleted: boolean;
  incomingData: Record<string, unknown>;
  incomingUpdatedAt: string;
  winningDeleted: boolean;
  winningData: Record<string, unknown>;
  winningUpdatedAt: string;
  revision: number;
  createdAt: string;
  projectId: string | null;
  projectName: string | null;
  boardId: string | null;
  boardName: string | null;
  entityLabel: string | null;
}

const DETECTED_AT = "2030-01-02T12:00:00.000Z";
const LOCAL_UPDATED_AT = "2030-01-02T10:00:00.000Z";
const CLOUD_UPDATED_AT = "2030-01-02T11:00:00.000Z";

function boardConflict(
  id: string,
  options: {
    name: string;
    localName: string;
    cloudName: string;
    projectName: string;
  },
): ConflictView {
  const entityId = `${id}-board`;
  return {
    id,
    entityType: "board",
    entityId,
    incomingDeleted: false,
    incomingData: {
      id: entityId,
      name: options.localName,
      description: "Local description",
      project_id: null,
      folder_id: null,
      type: "kanban",
      position: 0,
    },
    incomingUpdatedAt: LOCAL_UPDATED_AT,
    winningDeleted: false,
    winningData: {
      id: entityId,
      name: options.cloudName,
      description: "Cloud description",
      project_id: null,
      folder_id: null,
      type: "kanban",
      position: 0,
    },
    winningUpdatedAt: CLOUD_UPDATED_AT,
    revision: 3,
    createdAt: DETECTED_AT,
    projectId: null,
    projectName: options.projectName,
    boardId: null,
    boardName: options.name,
    entityLabel: options.name,
  };
}

async function mockConflictResponses(
  page: Page,
  sequence: ConflictView[][],
): Promise<void> {
  let requestIndex = 0;
  await page.route("**/api/sync/conflicts", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    const index = Math.min(requestIndex, sequence.length - 1);
    const conflicts = sequence[index] ?? [];
    requestIndex += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ conflicts }),
    });
  });
}

async function installConflictBridge(
  page: Page,
  failingIds: string[] = [],
): Promise<void> {
  await installDesktopBridge(page);
  await page.addInitScript(
    ({ failures }) => {
      const testWindow = window as unknown as {
        __conflictCalls?: Array<{ id: string; choice: string }>;
        masarDesktop: {
          resolveSyncConflict: (
            conflictId: string,
            choice: string,
          ) => Promise<void>;
        };
      };
      const calls: Array<{ id: string; choice: string }> = [];
      testWindow.__conflictCalls = calls;
      testWindow.masarDesktop.resolveSyncConflict = async (
        conflictId,
        choice,
      ) => {
        calls.push({ id: conflictId, choice });
        if (failures.includes(conflictId)) {
          throw new Error(`Could not resolve ${conflictId}`);
        }
      };
    },
    { failures: failingIds },
  );
}

async function conflictCalls(
  page: Page,
): Promise<Array<{ id: string; choice: string }>> {
  return page.evaluate(() => {
    const testWindow = window as unknown as {
      __conflictCalls?: Array<{ id: string; choice: string }>;
    };
    return testWindow.__conflictCalls ?? [];
  });
}

function conflictCard(page: Page, title: string) {
  return page.locator('[data-slot="card"]').filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
}

test.describe("sync conflicts", () => {
  test("shows a loading state until conflicts arrive", async ({ page }) => {
    const gate = createGate();
    const conflict = boardConflict("conflict-loading", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    await page.route("**/api/sync/conflicts", async (route) => {
      await gate.wait;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ conflicts: [conflict] }),
      });
    });

    await page.goto("/conflicts");
    const loading = page.locator('[role="status"][aria-busy="true"]');
    await expect(loading).toContainText("Loading sync conflicts");

    gate.release();
    await expect(
      page.getByRole("heading", { name: "Roadmap", exact: true }),
    ).toBeVisible();
    await expect(loading).toHaveCount(0);
  });

  test("shows an error state and retries loading conflicts", async ({
    page,
  }) => {
    const conflict = boardConflict("conflict-retry", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    let attempts = 0;
    await page.route("**/api/sync/conflicts", async (route) => {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Conflict store unavailable" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ conflicts: [conflict] }),
      });
    });

    await page.goto("/conflicts");
    await expect(
      page.getByText("Could not load sync conflicts", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Conflict store unavailable")).toBeVisible();

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("heading", { name: "Roadmap", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Could not load sync conflicts", { exact: true }),
    ).toHaveCount(0);
    expect(attempts).toBe(2);
  });

  test("shows an empty state when there are no conflicts", async ({ page }) => {
    await mockConflictResponses(page, [[]]);

    await page.goto("/conflicts");
    await expect(
      page.getByRole("heading", { name: "Sync conflicts", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No sync conflicts", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Everything has converged across this device and the cloud."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Keep cloud version" }),
    ).toHaveCount(0);
  });

  test("resolves individual conflicts with the cloud or device version", async ({
    page,
  }) => {
    const roadmap = boardConflict("conflict-1", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    const website = boardConflict("conflict-2", {
      name: "Website refresh",
      localName: "Local site",
      cloudName: "Cloud site",
      projectName: "Marketing",
    });
    await installConflictBridge(page);
    await mockConflictResponses(page, [[roadmap, website], [website], []]);

    await page.goto("/conflicts");
    const roadmapCard = conflictCard(page, "Roadmap");
    const websiteCard = conflictCard(page, "Website refresh");
    await expect(roadmapCard).toBeVisible();
    await expect(websiteCard).toBeVisible();
    await expect(roadmapCard.getByText("Local roadmap", { exact: true })).toBeVisible();
    await expect(roadmapCard.getByText("Cloud roadmap", { exact: true })).toBeVisible();
    await expect(
      roadmapCard.getByText("Operations / Roadmap", { exact: true }),
    ).toBeVisible();
    await expect(
      websiteCard.getByText("Marketing / Website refresh", { exact: true }),
    ).toBeVisible();

    await roadmapCard
      .getByRole("button", { name: "Keep cloud version", exact: true })
      .click();
    await expect(page.getByText("Cloud version kept", { exact: true })).toBeVisible();
    await expect(roadmapCard).toHaveCount(0);
    await expect(websiteCard).toBeVisible();

    await websiteCard
      .getByRole("button", { name: "Keep this device’s version", exact: true })
      .click();
    await expect(
      page.getByText("This device’s version kept", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No sync conflicts", { exact: true })).toBeVisible();
    expect(await conflictCalls(page)).toEqual([
      { id: "conflict-1", choice: "cloud" },
      { id: "conflict-2", choice: "local" },
    ]);
  });

  test("resolves all conflicts with the device version", async ({ page }) => {
    const first = boardConflict("conflict-local-1", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    const second = boardConflict("conflict-local-2", {
      name: "Website refresh",
      localName: "Local site",
      cloudName: "Cloud site",
      projectName: "Marketing",
    });
    await installConflictBridge(page);
    await mockConflictResponses(page, [[first, second], []]);

    await page.goto("/conflicts");
    await expect(
      page.getByText("2 conflicts", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Keep this device for all", exact: true })
      .click();
    await expect(
      page.getByText("All conflicts kept this device’s version", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText("2 resolved.")).toBeVisible();
    await expect(page.getByText("No sync conflicts", { exact: true })).toBeVisible();
    expect(await conflictCalls(page)).toEqual([
      { id: "conflict-local-1", choice: "local" },
      { id: "conflict-local-2", choice: "local" },
    ]);
  });

  test("reports partial bulk resolution failures and keeps unresolved conflicts", async ({
    page,
  }) => {
    const first = boardConflict("conflict-bulk-1", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    const second = boardConflict("conflict-bulk-2", {
      name: "Website refresh",
      localName: "Local site",
      cloudName: "Cloud site",
      projectName: "Marketing",
    });
    const third = boardConflict("conflict-bulk-3", {
      name: "Mobile app",
      localName: "Local app",
      cloudName: "Cloud app",
      projectName: "Product",
    });
    await installConflictBridge(page, ["conflict-bulk-2"]);
    await mockConflictResponses(page, [[first, second, third], [second]]);

    await page.goto("/conflicts");
    await page
      .getByRole("button", { name: "Keep cloud for all", exact: true })
      .click();
    await expect(
      page.getByText("Some conflicts could not be resolved", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("2 resolved, 1 still need attention."),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Website refresh", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Roadmap", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Mobile app", exact: true }),
    ).toHaveCount(0);
    expect(await conflictCalls(page)).toEqual([
      { id: "conflict-bulk-1", choice: "cloud" },
      { id: "conflict-bulk-2", choice: "cloud" },
      { id: "conflict-bulk-3", choice: "cloud" },
    ]);
  });

  test("requires the desktop bridge to resolve conflicts", async ({ page }) => {
    const conflict = boardConflict("conflict-browser", {
      name: "Roadmap",
      localName: "Local roadmap",
      cloudName: "Cloud roadmap",
      projectName: "Operations",
    });
    await mockConflictResponses(page, [[conflict]]);

    await page.goto("/conflicts");
    await page
      .getByRole("button", { name: "Keep cloud version", exact: true })
      .click();
    await expect(
      page.getByText("Conflict resolution requires the desktop app.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Roadmap", exact: true }),
    ).toBeVisible();
  });
});
