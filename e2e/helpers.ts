import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=",
  "base64",
);

export interface ApiBoard {
  id: string;
  name: string;
  description: string | null;
  projectId: string | null;
  type: "kanban" | "whiteboard" | "note";
}

export interface ApiProject {
  id: string;
  name: string;
}

export interface ApiFolder {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
}

export interface ApiColumn {
  id: string;
  name: string;
  isDone: boolean;
}

export interface ApiTask {
  id: string;
  title: string;
  columnId: string;
  dueDate?: string | null;
  priority?: string | null;
}

export async function createProject(
  request: APIRequestContext,
  name: string,
  description?: string,
): Promise<ApiProject> {
  const response = await request.post("/api/projects", {
    data: { name, ...(description ? { description } : {}) },
  });
  expect(response.ok(), `Project creation failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { project: ApiProject };
  return body.project;
}

export async function deleteProject(request: APIRequestContext, projectId: string): Promise<void> {
  const archive = await request.post(`/api/projects/${projectId}/archive`);
  expect(archive.ok(), `Project archive failed with ${archive.status()}`).toBeTruthy();
  const detail = await request.get(`/api/projects/${projectId}`);
  expect(detail.ok(), `Project fetch failed with ${detail.status()}`).toBeTruthy();
  const body = (await detail.json()) as { project: { project: { name: string } } };
  const remove = await request.delete(`/api/projects/${projectId}`, {
    data: { confirmation: body.project.project.name },
  });
  expect(remove.ok(), `Project deletion failed with ${remove.status()}`).toBeTruthy();
}

export async function createBoard(
  request: APIRequestContext,
  name: string,
  options: {
    projectId?: string;
    folderId?: string | null;
    type?: "kanban" | "whiteboard" | "note";
    description?: string;
  } = {},
): Promise<ApiBoard> {
  const response = await request.post("/api/boards", {
    data: { name, ...options },
  });
  expect(response.ok(), `Board creation failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { board: ApiBoard };
  return body.board;
}

export async function createFolder(
  request: APIRequestContext,
  name: string,
  projectId: string,
  parentId: string | null = null,
): Promise<ApiFolder> {
  const response = await request.post("/api/folders", {
    data: { name, projectId, parentId },
  });
  expect(response.ok(), `Folder creation failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { folder: ApiFolder };
  return body.folder;
}

export async function getBoardDetail(
  request: APIRequestContext,
  boardId: string,
): Promise<{ columns: ApiColumn[]; tasks: ApiTask[] }> {
  const response = await request.get(`/api/boards/${boardId}`);
  expect(response.ok(), `Board fetch failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as {
    board: { columns: ApiColumn[]; tasks: ApiTask[] };
  };
  return body.board;
}

export async function createTask(
  request: APIRequestContext,
  boardId: string,
  input: {
    columnId: string;
    title: string;
    priority?: string;
    dueDate?: string | null;
    complexity?: string;
  },
): Promise<ApiTask> {
  const response = await request.post(`/api/boards/${boardId}/tasks`, {
    data: input,
  });
  expect(response.ok(), `Task creation failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { task: ApiTask };
  return body.task;
}

export async function deleteBoard(request: APIRequestContext, boardId: string): Promise<void> {
  const response = await request.delete(`/api/boards/${boardId}`);
  expect(response.ok(), `Board deletion failed with ${response.status()}`).toBeTruthy();
}

export async function saveNoteDocument(
  request: APIRequestContext,
  boardId: string,
  document: string,
): Promise<void> {
  const response = await request.put(`/api/boards/${boardId}/document`, {
    data: { document },
  });
  expect(response.ok(), `Document save failed with ${response.status()}`).toBeTruthy();
}

export interface StoredNote {
  document: string;
  format: "rich" | "markdown";
  markdown: string | null;
}

export async function readStoredNote(
  request: APIRequestContext,
  boardId: string,
): Promise<StoredNote> {
  const response = await request.get(`/api/boards/${boardId}/document`);
  expect(response.ok(), `Note fetch failed with ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { document: StoredNote };
  return body.document;
}

/**
 * Waits until autosave has persisted the expected content. The "Saved"
 * indicator stays visible between saves, so it cannot prove that the latest
 * edit reached the server.
 */
export async function expectStoredNote(
  request: APIRequestContext,
  boardId: string,
  expected: Partial<Record<keyof StoredNote, unknown>>,
): Promise<void> {
  await expect.poll(() => readStoredNote(request, boardId)).toMatchObject(expected);
}

export function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const DISCONNECTED_PREMIUM_STATUS = {
  connected: false,
  user: null,
  entitlement: null,
  subscription: null,
  billingConfigured: false,
  error: null,
};

/**
 * Browser-only stand-in for the Electron preload bridge. Specs that need
 * different behaviour patch `window.masarDesktop` in a later init script;
 * init scripts run in registration order.
 */
export async function installDesktopBridge(
  page: Page,
  options: {
    premiumStatus?: unknown;
    syncPhase?: "idle" | "disconnected" | "syncing" | "error";
    /** Boot status for the first sync of a freshly signed-in account. */
    initialSync?: boolean;
    lastError?: string | null;
    /** Synchronous startup auth flag the sidebar reads before first render. */
    authenticated?: boolean;
  } = {},
): Promise<void> {
  await page.addInitScript(
    ({ premiumStatus, disconnected, syncPhase, initialSync, lastError, authenticated }) => {
      const syncStatus = (
        phase: string,
        initialSyncFlag = false,
        lastErrorValue: string | null = null,
        revokedProjectIdsValue: string[] = [],
      ) => ({
        phase,
        lastSyncedAt: null,
        pendingChanges: 0,
        lastError: lastErrorValue,
        lastConflictCount: 0,
        skippedChanges: 0,
        rejectedChanges: 0,
        initialSync: initialSyncFlag,
        revokedProjectIds: revokedProjectIdsValue,
      });
      // The main process keeps the flag in memory across renderer reloads;
      // localStorage is the closest browser stand-in so a dismissal survives
      // `page.reload()` in specs.
      let bootInitialSync =
        localStorage.getItem("__masarInitialSync") === "0" ? false : initialSync;
      const listeners = new Set<(status: unknown) => void>();
      const notificationListeners = new Set<() => void>();
      const membershipListeners = new Set<(event: { projectId: string | null }) => void>();
      const profileListeners = new Set<(event: { userId: string }) => void>();
      const testWindow = window as unknown as {
        masarDesktop?: unknown;
        __masarEmitSync?: (
          phase: string,
          initialSyncFlag?: boolean,
          lastErrorValue?: string | null,
          revokedProjectIdsValue?: string[],
        ) => void;
        __masarEmitMembership?: (projectId: string | null) => void;
      };
      testWindow.__masarEmitSync = (
        phase: string,
        initialSyncFlag = false,
        lastErrorValue: string | null = null,
        revokedProjectIdsValue: string[] = [],
      ) => {
        for (const listener of listeners)
          listener(syncStatus(phase, initialSyncFlag, lastErrorValue, revokedProjectIdsValue));
      };
      testWindow.__masarEmitMembership = (projectId: string | null) => {
        for (const listener of membershipListeners) listener({ projectId });
      };
      testWindow.masarDesktop = {
        initialTheme: "system",
        initialAuthenticated: authenticated ?? true,
        initialSidebarState: {
          collapsedProjects: [],
          collapsedFolders: [],
          railCollapsed: false,
        },
        initialBoardSorts: {},
        setTheme: async (theme: string) => theme,
        setSidebarState: async () => undefined,
        setBoardSort: async () => undefined,
        getState: async () => ({
          isDesktop: true,
          mode: "local",
          version: "e2e",
        }),
        getPremiumStatus: async () => premiumStatus,
        login: async () => premiumStatus,
        register: async () => premiumStatus,
        requestPasswordReset: async () => ({ message: "" }),
        logout: async () => disconnected,
        deleteAccount: async () => ({
          status: disconnected,
          cleanupWarning: null,
        }),
        startCheckout: async () => ({ url: "https://example.test" }),
        openPortal: async () => ({ url: "https://example.test" }),
        refreshBilling: async () => premiumStatus,
        syncNow: async () => syncStatus(syncPhase, bootInitialSync, lastError),
        getSyncStatus: async () => syncStatus(syncPhase, bootInitialSync, lastError),
        // Mirrors the main process: the flag is cleared in memory (localStorage
        // stands in for main-process state across reloads) and broadcast, so
        // the gate disappears and never re-appears.
        dismissInitialSync: async () => {
          bootInitialSync = false;
          localStorage.setItem("__masarInitialSync", "0");
          for (const listener of listeners) listener(syncStatus("idle", false, null));
        },
        resolveSyncConflict: async () => undefined,
        importLocalWorkspace: async () => ({ boards: 0, tasks: 0 }),
        exportBackup: async () => ({ canceled: true }),
        inspectBackup: async () => ({ canceled: true }),
        restoreBackup: async () => ({
          mode: "offline",
          summary: {
            projects: 0,
            folders: 0,
            boards: 0,
            columns: 0,
            labels: 0,
            tasks: 0,
            taskLabels: 0,
            subtasks: 0,
            comments: 0,
            taskImages: 0,
            whiteboards: 0,
            notes: 0,
          },
          cleanupWarning: null,
        }),
        notifyDataChanged: async () => undefined,
        onSyncStatus: (listener: (status: unknown) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        onNotification: (listener: () => void) => {
          notificationListeners.add(listener);
          return () => notificationListeners.delete(listener);
        },
        onMembershipChanged: (listener: (event: { projectId: string | null }) => void) => {
          membershipListeners.add(listener);
          return () => membershipListeners.delete(listener);
        },
        onProfileChanged: (listener: (event: { userId: string }) => void) => {
          profileListeners.add(listener);
          return () => profileListeners.delete(listener);
        },
      };
    },
    {
      premiumStatus: options.premiumStatus ?? DISCONNECTED_PREMIUM_STATUS,
      disconnected: DISCONNECTED_PREMIUM_STATUS,
      syncPhase: options.syncPhase ?? "idle",
      initialSync: options.initialSync ?? false,
      lastError: options.lastError ?? null,
      authenticated: options.authenticated ?? true,
    },
  );
}

export async function emitSyncStatus(
  page: Page,
  phase: "syncing" | "idle" | "error",
  options: {
    initialSync?: boolean;
    lastError?: string | null;
    revokedProjectIds?: string[];
  } = {},
): Promise<void> {
  await page.evaluate(
    ({ phase: value, initialSync, lastError, revokedProjectIds }) => {
      const emit = (
        window as unknown as {
          __masarEmitSync?: (
            phase: string,
            initialSync?: boolean,
            lastError?: string | null,
            revokedProjectIds?: string[],
          ) => void;
        }
      ).__masarEmitSync;
      emit?.(value, initialSync, lastError, revokedProjectIds);
    },
    { phase, ...options },
  );
}

export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()}`);
    }
  });
  return errors;
}

export function columnByName(columns: ApiColumn[], name: string): ApiColumn {
  const column = columns.find((item) => item.name === name);
  if (!column) throw new Error(`Column ${name} not found`);
  return column;
}

export async function dropFiles(
  page: Page,
  target: Locator,
  files: Array<{ name: string; buffer: Buffer; mimeType?: string }>,
  point: { clientX: number; clientY: number },
): Promise<void> {
  const dataTransfer = await page.evaluateHandle(
    (entries) => {
      const transfer = new DataTransfer();
      for (const entry of entries) {
        const bytes = Uint8Array.from(atob(entry.base64), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], entry.name, { type: entry.type }));
      }
      return transfer;
    },
    files.map((file) => ({
      name: file.name,
      base64: file.buffer.toString("base64"),
      type: file.mimeType ?? "image/png",
    })),
  );
  await target.dispatchEvent("dragenter", { dataTransfer, ...point });
  await target.dispatchEvent("dragover", { dataTransfer, ...point });
  await target.dispatchEvent("drop", { dataTransfer, ...point });
  await dataTransfer.dispose();
}

/** A promise the test resolves itself, for holding a routed request open. */
export function createGate(): { wait: Promise<void>; release: () => void } {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

export async function mockPremiumImageStorage(
  page: Page,
  imageId: string,
  uploadGate: Promise<void>,
  options: { failedUploads?: number } = {},
): Promise<void> {
  let uploadAttempts = 0;
  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "local-user",
          name: "Premium Person",
          email: "premium@example.test",
          premium: true,
          imageStorage: true,
        },
      }),
    }),
  );
  await page.route("**/api/images", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    uploadAttempts += 1;
    if (uploadAttempts <= (options.failedUploads ?? 0)) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Image storage is temporarily unavailable" }),
      });
      return;
    }
    await uploadGate;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ image: { id: imageId } }),
    });
  });
  await page.route(`**/api/images/${imageId}*`, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
}

// dnd-kit only starts a drag after the pointer has moved a few pixels, and it
// tracks intermediate moves, so a single-jump dragTo is unreliable.
export async function dragWithMouse(
  page: Page,
  source: Locator,
  target: Locator,
  dropAt: (box: { x: number; y: number; width: number; height: number }) => {
    x: number;
    y: number;
  } = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
): Promise<void> {
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  if (!sourceBox || !targetBox) throw new Error("Missing drag geometry");

  const start = {
    x: sourceBox.x + sourceBox.width / 2,
    y: sourceBox.y + sourceBox.height / 2,
  };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 4 });
  const end = dropAt(targetBox);
  await page.mouse.move(end.x, end.y, { steps: 24 });
  await page.mouse.up();
}
