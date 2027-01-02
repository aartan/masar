import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, shell } from "electron";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { DELETE_ACCOUNT_PHRASE } from "../../src/lib/premium-types";
import type { AccountDeletionResult, PremiumStatus, SyncStatus } from "../../src/lib/premium-types";
import {
  parseCredentials,
  parseEmail,
  parseRegistration,
  requireTrimmedString,
} from "../../src/lib/premium-credentials";
import type { DesktopState, ThemePreference } from "../../src/lib/desktop-bridge";
import type {
  BackupExportResult,
  BackupInspectionResult,
  BackupRecoverResult,
  BackupRestoreResult,
} from "../../src/lib/desktop-bridge";
import { assertNoEmbeddedImagesForOnlineRestore } from "../../src/backup/embedded-images";
import {
  maxBackupBytes,
  parseBackup,
  summarizeBackup,
  type BackupFile,
} from "../../src/backup/format";
import { installAppMenu } from "./menu";
import { registerLifecycle } from "./lifecycle";
import {
  databaseUrl,
  logFile,
  recoveryDirectory,
  rendererDir,
  syncDatabaseUrl,
  syncDirectory,
  userDataDirectory,
} from "./paths";
import { PremiumApiClient, PremiumApiError } from "./premium/client";
import { EntitlementCache } from "./premium/entitlement-cache";
import { probeRemoteData } from "./premium/initial-sync";
import { removeSyncMirrorFiles, syncMirrorFileName } from "./premium/local-data";
import {
  LocalRestoreAfterCloudError,
  resumeOnlineRestore,
  restoreCloudAndLocal,
  restoreLocalWorkspaceOnly,
  withSyncPause,
  type CloudRestoreResult,
  type LocalApi,
  type RestoreJournalStore,
} from "./premium/restore";
import { createFileRestoreJournalStore } from "./premium/restore-journal";
import { SyncEngine } from "./premium/sync-engine";
import { subscribeToEvents } from "./premium/events";
import { loadStatusView } from "./premium/status";
import {
  clearPremiumSession,
  loadPremiumSession,
  savePremiumSession,
  type StoredPremiumSession,
} from "./premium/token-store";
import {
  readBoardSorts,
  readThemePreference,
  readSidebarState,
  resolveApiUrl,
  writeBoardSort,
  writeSidebarState,
  writeThemePreference,
} from "./settings";
import { getFreePort } from "./server/free-port";
import { waitForHealth } from "./server/health";
import { runMigrations, startServer, type ServerHandle } from "./server/start";

const MAX_PORT_ATTEMPTS = 3;
const HEALTH_TIMEOUT_MS = 60_000;
const APP_USER_MODEL_ID = "com.masar.app";

let server: ServerHandle | null = null;
let mainWindow: BrowserWindow | null = null;
let origin = "";
let startUrl = "";
let localApiOrigin = "";
let activeApiUrl = "";
let session: StoredPremiumSession | null = null;
let premiumClient: PremiumApiClient | null = null;
let shuttingDown = false;
let activeSyncUserId: string | null = null;
/** Prevents the sync interval from starting a new cycle during deletion. */
let deletingPremiumAccount = false;
/**
 * Pauses sync while a workspace restore is in progress so local edits or
 * background pushes cannot interleave with the replacement and reintroduce
 * pre-restore data. Mirrors `deletingPremiumAccount` by making the sync engine
 * see no client.
 */
let restoringWorkspace = false;
let restoreJournalStore: RestoreJournalStore | null = null;
/** The most recently inspected backup, awaiting the user's confirmation. */
let pendingBackup: {
  handle: string;
  fileName: string;
  exportedAt: string;
  backup: BackupFile;
} | null = null;

function log(line: string): void {
  console.log(line);
  try {
    const file = logFile();
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never crash the app */
  }
}

function fatal(title: string, detail: string): never {
  log(`[fatal] ${title}: ${detail}`);
  dialog.showErrorBox(title, detail);
  app.exit(1);
  throw new Error(detail);
}

function getRestoreJournalStore(): RestoreJournalStore {
  if (!restoreJournalStore) {
    restoreJournalStore = createFileRestoreJournalStore(userDataDirectory());
  }
  return restoreJournalStore;
}

/**
 * One entitlement fetch per minute, shared by the sync engine (per cycle)
 * and the renderer's premium-status reads. The server still enforces
 * entitlement on every push, so a cached read never authorizes a stale write.
 */
const entitlementCache = new EntitlementCache(() => {
  if (!premiumClient) throw new Error("No premium session.");
  return premiumClient.entitlement();
});

const syncEngine = new SyncEngine({
  getClient: () => (deletingPremiumAccount || restoringWorkspace ? null : premiumClient),
  getEntitlement: () => entitlementCache.get(),
  getLocalOrigin: () => localApiOrigin || origin,
  isOnline: () => net.isOnline(),
  log,
  onStatus: (status) => broadcastSyncStatus(status),
  onUnauthorized: (client) => {
    // Ignore 401s from a sync cycle that belonged to a previous session; only
    // expire the session when the rejected client is still the active one.
    if (!session || !premiumClient || premiumClient !== client) return;
    void handleSessionExpired();
  },
});

/**
 * The API revoked or rejected the premium token (for example on logout from
 * another device). Drop the session and move back to the local workspace.
 */
function handleSessionExpired(): void {
  if (!session) return;
  const expired = session;
  session = null;
  premiumClient = null;
  entitlementCache.invalidate();
  clearPremiumSession();
  syncEngine.disconnect();
  log(`[premium] session expired for ${expired.user.email}`);
  void (async () => {
    try {
      await switchWorkspace(null);
    } catch (error) {
      log(`[premium] could not restore the local workspace: ${String(error)}`);
    }
  })();
}

function broadcastSyncStatus(status: SyncStatus): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("masar:sync-status", status);
  }
}

/**
 * Re-fetch the account's own profile (name, email, picture) and persist the
 * fresher snapshot. Offline or server trouble keeps the stored snapshot;
 * only an auth rejection expires the session.
 */
async function refreshSessionUser(client: PremiumApiClient): Promise<void> {
  if (!session) return;
  try {
    const { user } = await client.me();
    if (session.user.id !== user.id) return;
    const next: StoredPremiumSession = {
      ...session,
      user: { ...session.user, ...user },
    };
    try {
      savePremiumSession(next);
    } catch (error) {
      log(`[premium] could not persist refreshed profile: ${String(error)}`);
    }
    session = next;
  } catch (error) {
    if (error instanceof PremiumApiError && error.status === 401) {
      handleSessionExpired();
      return;
    }
    log(`[premium] could not refresh profile: ${String(error)}`);
  }
}

function disconnectedStatus(error: string | null = null): PremiumStatus {
  return {
    connected: false,
    user: null,
    entitlement: null,
    subscription: null,
    billingConfigured: false,
    error,
  };
}

async function getPremiumStatus(): Promise<PremiumStatus> {
  const currentSession = session;
  const client = premiumClient;
  if (!currentSession || !client) return disconnectedStatus();
  try {
    // Entitlement and the account profile are independent reads; run them
    // concurrently so the status view costs one round-trip, not two.
    const billing = await loadStatusView(
      () => entitlementCache.get(),
      () => refreshSessionUser(client),
    );
    if (!session) {
      return disconnectedStatus("Your premium session expired. Sign in again.");
    }
    return {
      connected: true,
      user: session.user,
      entitlement: billing.entitlement,
      subscription: billing.subscription,
      billingConfigured: billing.billingConfigured,
      error: null,
    };
  } catch (error) {
    if (error instanceof PremiumApiError && error.status === 401) {
      // Only expire the session if the rejected client is still the current
      // one; a sign-in may have completed while this request was in flight.
      if (premiumClient === client) {
        handleSessionExpired();
        return disconnectedStatus("Your premium session expired. Sign in again.");
      }
      return disconnectedStatus();
    }
    return {
      connected: true,
      user: currentSession.user,
      entitlement: null,
      subscription: null,
      billingConfigured: false,
      error: error instanceof Error ? error.message : "Could not reach the premium sync server.",
    };
  }
}

function getSyncStatus(): SyncStatus {
  if (!session) {
    return {
      phase: "disconnected",
      lastSyncedAt: null,
      pendingChanges: 0,
      lastError: null,
      lastConflictCount: 0,
      skippedChanges: 0,
      rejectedChanges: 0,
      initialSync: false,
      revokedProjectIds: [],
    };
  }
  return syncEngine.getStatus();
}

/**
 * The Window Controls Overlay style for the frameless Windows/Linux window.
 * The background `color` is fully transparent so the region behind the native
 * window controls always shows whatever the page renders there: the app
 * background normally, and a dimmed backdrop + panel surface when a sheet or
 * dialog (e.g. the task details panel) is open. A static theme colour would
 * keep that strip undimmed and mismatch the sheet in every theme.
 * `symbolColor` matches the `--foreground` theme tokens in
 * `src/styles/globals.css` so the button symbols keep their theme contrast.
 */
function titleBarOverlayStyle(dark: boolean): Electron.TitleBarOverlayOptions {
  return dark
    ? { color: "#00000000", symbolColor: "#e9e8e2" }
    : { color: "#00000000", symbolColor: "#161b16" };
}

/**
 * Window chrome per platform. Every platform uses a frameless window so the
 * renderer can draw one consistent, minimal top layout: a slim drag band
 * above the content column and the sidebar's first row aligned with the page
 * content at the same height (slightly taller on macOS to keep the traffic
 * lights clear of the sidebar).
 *
 * - macOS keeps the native traffic lights (top-left), which float over the
 *   sidebar's drag spacer; the window corners round natively.
 * - Windows and Linux use the Window Controls Overlay (the native
 *   minimise/maximise/close buttons, top-right) with a 36px height; the
 *   buttons extend 12px below the band over content that is left-aligned
 *   there, keeping the visible top gap minimal.
 * - Windows 11 (build >= 22000): DWM rounds the window via `roundedCorners`.
 *   Windows 10 has no native rounding; Electron documents `roundedCorners` as
 *   a no-op there.
 * - Linux: frameless windows get native rounded corners when the desktop
 *   environment supports client-side decorations (Electron 43+).
 *
 * The transparent-window + CSS border-radius fallback for the remaining
 * environments was deliberately rejected: Electron documents transparent
 * windows as non-resizable and unable to maximise on Windows, which would
 * regress this window. Those environments keep square corners, matching the
 * platform's own look.
 */
function windowChromeOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    return { titleBarStyle: "hidden" };
  }
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: { ...titleBarOverlayStyle(nativeTheme.shouldUseDarkColors), height: 36 },
    roundedCorners: true,
  };
}

/** Keep the Window Controls Overlay colour in step with the resolved theme. */
function syncWindowOverlay(): void {
  if (process.platform === "darwin") return;
  const overlay = titleBarOverlayStyle(nativeTheme.shouldUseDarkColors);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitleBarOverlay(overlay);
  }
}

function createWindow(): void {
  if (mainWindow || !origin) return;
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 720,
    minHeight: 480,
    show: false,
    ...windowChromeOptions(),
    title: "Masar",
    backgroundColor: "#0b0b0c",
    icon: devWindowIcon(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    broadcastSyncStatus(getSyncStatus());
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      const target = new URL(url);
      const current = new URL(origin);
      if (target.origin !== current.origin) {
        event.preventDefault();
        if (/^https?:/i.test(url)) void shell.openExternal(url);
      }
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      if (!/^https?:/i.test(validatedURL)) return;
      log(`[window] load failed (${errorCode}) ${validatedURL}: ${errorDescription}`);
      showLoadError(errorDescription);
    },
  );
  void mainWindow.loadURL(startUrl || origin).catch(() => {
    /* did-fail-load renders the retry page */
  });
}

function devWindowIcon(): string | undefined {
  if (app.isPackaged) return undefined;
  const icon = path.join(app.getAppPath(), "desktop", "build", "icon.png");
  return existsSync(icon) ? icon : undefined;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showLoadError(description: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const target = escapeHtml(startUrl || origin);
  const detail = escapeHtml(description);
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Masar could not start</title>
    <style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f6f1;color:#20241f;font-family:ui-sans-serif,system-ui,sans-serif;padding:24px}main{max-width:440px;text-align:center}h1{font-size:24px;margin:0 0 10px}p{font-size:14px;line-height:1.6;opacity:.7}button{margin-top:20px;height:36px;padding:0 16px;border:0;border-radius:8px;background:#2f5d46;color:white;font-size:13px;font-weight:600;cursor:pointer}</style>
    </head><body><main><h1>Masar could not open its local workspace</h1>
    <p>${detail}</p><p>The local database and your work are safe.</p>
    <button onclick="location.href='${target}'">Try again</button></main></body></html>`;
  void mainWindow
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
    .then(() => mainWindow?.show())
    .catch((error) => log(`[window] could not show retry page: ${String(error)}`));
}

function serverOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * Environment for the local API process. When `syncUser` is present the
 * process serves that premium account's sync mirror database and advertises it
 * through `MASAR_SYNC_SCOPE`; the sync routes refuse to mutate any database
 * without a matching scope, which keeps local workspace data out of reach of
 * sync requests for good.
 */
function serverEnvFor(
  targetDatabaseUrl: string,
  syncUser: StoredPremiumSession["user"] | null,
): Record<string, string> {
  return {
    HOSTNAME: "127.0.0.1",
    DATABASE_URL: targetDatabaseUrl,
    MASAR_STATIC_DIR: rendererDir(),
    MASAR_APP_VERSION: app.getVersion(),
    MASAR_BACKUP_DIR: recoveryDirectory(),
    NODE_ENV: "production",
    ...(syncUser
      ? {
          MASAR_SYNC_SCOPE: syncUser.id,
          MASAR_SYNC_USER_ID: syncUser.id,
          MASAR_SYNC_USER_NAME: syncUser.name,
          MASAR_SYNC_USER_EMAIL: syncUser.email,
          // The import action reads the local workspace file; never the other
          // way around.
          MASAR_LOCAL_DB_URL: databaseUrl(),
          // Image uploads/downloads are proxied to the Premium API with the
          // signed-in token. R2 credentials never reach the desktop.
          ...(activeApiUrl && session
            ? {
                MASAR_API_URL: activeApiUrl,
                MASAR_SYNC_TOKEN: session.token,
              }
            : {}),
        }
      : {}),
  };
}

async function launchServer(
  targetDatabaseUrl: string,
  syncUser: StoredPremiumSession["user"] | null,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_PORT_ATTEMPTS; attempt += 1) {
    const port = await getFreePort("127.0.0.1");
    const env = {
      ...serverEnvFor(targetDatabaseUrl, syncUser),
      PORT: String(port),
    };
    const handle = startServer(env, log);
    const candidateOrigin = serverOrigin(port);
    try {
      await Promise.race([
        waitForHealth(`${candidateOrigin}/api/health`, { timeoutMs: HEALTH_TIMEOUT_MS }),
        handle.exited.then((code) => {
          throw new Error(`server exited early with code ${code}`);
        }),
      ]);
      server = handle;
      origin = candidateOrigin;
      localApiOrigin = candidateOrigin;
      return;
    } catch (error) {
      handle.kill();
      const message = error instanceof Error ? error.message : String(error);
      log(`[local] attempt ${attempt} failed: ${message}`);
      if (!message.includes("EADDRINUSE") || attempt === MAX_PORT_ATTEMPTS) throw error;
    }
  }
}

function watchServerExit(handle: ServerHandle): void {
  void handle.exited.then((exitCode) => {
    // Ignore the exit of a server that was deliberately replaced by a
    // workspace switch or an intentional shutdown.
    if (shuttingDown || server !== handle) return;
    fatal("Masar local workspace stopped", `The local API exited unexpectedly (code ${exitCode}).`);
  });
}

/**
 * The previous server process is stopped first so no request can land on the
 * old database after the switch. A sync cycle that is still in flight either
 * completes against the old process or fails cleanly; the scope guard in the
 * sync routes makes it impossible for it to write into the wrong database.
 *
 * Switches are serialised: a session expiry and a new sign-in can race, and
 * only the last requested workspace may win.
 */
let switchQueue: Promise<void> = Promise.resolve();

function switchWorkspace(
  syncUser: StoredPremiumSession["user"] | null,
  reloadPath = "/",
): Promise<void> {
  const next = switchQueue.then(() => performWorkspaceSwitch(syncUser, reloadPath));
  switchQueue = next.catch(() => undefined);
  return next;
}

function rendererUrl(path: string): string {
  return new URL(path.startsWith("/") ? path : `/${path}`, origin).toString();
}

async function performWorkspaceSwitch(
  syncUser: StoredPremiumSession["user"] | null,
  reloadPath: string,
): Promise<void> {
  if (isDevMode()) {
    // The development launcher owns the local API and cannot switch
    // databases. Premium sync is unavailable against the shared dev API; see
    // desktop/scripts/dev.ts.
    return;
  }

  const nextUserId = syncUser?.id ?? null;
  if (server && activeSyncUserId === nextUserId) {
    // An explicit post-switch path must still be honoured even without a
    // restart (account deletion navigates to a notice).
    if (reloadPath !== "/" && mainWindow && !mainWindow.isDestroyed()) {
      startUrl = rendererUrl(reloadPath);
      void mainWindow.loadURL(startUrl).catch(() => {
        /* did-fail-load renders the retry page */
      });
    }
    return;
  }

  const targetDatabaseUrl = syncUser ? syncDatabaseUrl(syncUser.id) : databaseUrl();

  const previous = server;
  server = null;
  activeSyncUserId = null;
  previous?.kill();
  if (previous) await previous.exited.catch(() => 0);

  if (syncUser) {
    // Keep the local workspace file migrated as well, so the explicit import
    // action can always read it (for example a fresh install that signs in
    // without ever opening the local workspace). Failure is not fatal: sync
    // itself never reads the local database.
    const localMigration = await runMigrations(log, databaseUrl());
    if (localMigration.code !== 0) {
      log(`[local] local workspace migration failed: ${localMigration.stderr.trim()}`);
    }
  }

  const { code, stderr } = await runMigrations(log, targetDatabaseUrl);
  if (code !== 0) {
    fatal("Database migration failed", stderr.trim() || `exit code ${code}`);
  }

  await launchServer(targetDatabaseUrl, syncUser);
  activeSyncUserId = nextUserId;
  watchServerExit(server!);
  startUrl = rendererUrl(reloadPath);
  if (mainWindow && !mainWindow.isDestroyed()) {
    // `origin` now points at the new server process; reload() would re-request
    // the old (dead) origin instead.
    void mainWindow.loadURL(startUrl).catch(() => {
      /* did-fail-load renders the retry page */
    });
  }
}

function isDevMode(): boolean {
  return Boolean(process.env.MASAR_DEV_SERVER_URL?.trim());
}

async function bootstrap(): Promise<void> {
  // safeStorage and userData paths are reliable once Electron is ready. Load
  // the premium session here rather than at module import time.
  activeApiUrl = resolveApiUrl();
  session = loadPremiumSession();
  if (session && session.apiUrl !== activeApiUrl) {
    // A token belongs to the server that issued it. Changing API addresses
    // always requires a fresh sign-in.
    clearPremiumSession();
    session = null;
  }
  premiumClient = session ? new PremiumApiClient(session.apiUrl, session.token) : null;

  if (isDevMode()) {
    origin = process.env.MASAR_DEV_SERVER_URL!.trim();
    startUrl = origin;
    localApiOrigin = process.env.MASAR_DEV_API_URL?.trim() || "http://127.0.0.1:4782";
    log(`[dev] renderer ${origin}, local API ${localApiOrigin}`);
    const startupRestoreWarning = await resumePendingRestoreOnStartup();
    createWindow();
    syncEngine.start();
    if (session) {
      void syncEngine.syncNow("startup");
      startRealtimeEvents();
    }
    showStartupRestoreWarning(startupRestoreWarning);
    return;
  }

  // A stored premium session means the app opens that account's sync mirror;
  // otherwise the local workspace.
  const syncUser = session?.user ?? null;
  const targetDatabaseUrl = syncUser ? syncDatabaseUrl(syncUser.id) : databaseUrl();

  const { code, stderr } = await runMigrations(log, targetDatabaseUrl);
  if (code !== 0) {
    fatal("Database migration failed", stderr.trim() || `exit code ${code}`);
  }

  try {
    await launchServer(targetDatabaseUrl, syncUser);
  } catch (error) {
    fatal("Masar local workspace failed to start", String(error));
  }
  activeSyncUserId = syncUser?.id ?? null;

  const startupRestoreWarning = await resumePendingRestoreOnStartup();

  startUrl = origin;
  createWindow();
  watchServerExit(server!);
  syncEngine.start();
  if (session) {
    void syncEngine.syncNow("startup");
    startRealtimeEvents();
  }
  showStartupRestoreWarning(startupRestoreWarning);
}

function showStartupRestoreWarning(message: string | null): void {
  if (!message) return;
  void dialog
    .showMessageBox({
      type: "warning",
      title: "Workspace restore incomplete",
      message,
      buttons: ["OK"],
    })
    .catch((error) => {
      log(`[backup] could not show the startup restore warning: ${String(error)}`);
    });
}

function requireClient(): PremiumApiClient {
  if (!premiumClient) {
    throw new Error("Sign in to premium sync first.");
  }
  return premiumClient;
}

function expireSession(): void {
  stopRealtimeEvents();
  clearPremiumSession();
  session = null;
  premiumClient = null;
  entitlementCache.invalidate();
  syncEngine.disconnect();
}

/**
 * SSE subscription for near-real-time collaboration triggers. The main
 * process owns the connection (it holds the token); events prompt an
 * incremental sync and refresh the renderer's notification centre.
 */
let realtimeAbort: AbortController | null = null;

function startRealtimeEvents(): void {
  stopRealtimeEvents();
  if (!session || !activeApiUrl) return;
  const controller = new AbortController();
  realtimeAbort = controller;
  subscribeToEvents({
    apiUrl: activeApiUrl,
    token: session.token,
    signal: controller.signal,
    log,
    onEvent: (event) => {
      if (event.type === "project_changed" || event.type === "membership_changed") {
        void syncEngine.syncNow("realtime");
      }
      if (event.type === "membership_changed") {
        broadcastMembershipChanged(event.projectId ?? null);
      }
      if (event.type === "profile_changed" && event.userId) {
        // Keep the stored session snapshot in step with the authoritative
        // profile so Settings and future sessions do not depend on a later
        // status refresh to learn about the change.
        const client = premiumClient;
        if (client && session?.user.id === event.userId) {
          void refreshSessionUser(client);
        }
        broadcastProfileChanged(event.userId);
      }
      broadcastNotification();
    },
    onDisconnect: (reason) => {
      if (reason === "auth" && realtimeAbort === controller) {
        void handleSessionExpired();
      }
    },
  });
}

function stopRealtimeEvents(): void {
  if (realtimeAbort) {
    realtimeAbort.abort();
    realtimeAbort = null;
  }
}

function broadcastNotification(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("masar:notification");
  }
}

/**
 * A membership change (invitation, role change, removal) reached this account:
 * the renderer refreshes the project's membership cache so permission state in
 * open views can never go stale waiting for the next pull.
 */
function broadcastMembershipChanged(projectId: string | null): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("masar:membership-changed", { projectId });
  }
}

/**
 * A collaborator's profile changed: the renderer refreshes shared-project
 * directories so avatars update without reassignment or restart.
 */
function broadcastProfileChanged(userId: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("masar:profile-changed", { userId });
  }
}

/**
 * Decide whether signing in should gate the app on an initial sync: only when
 * the account's mirror is fresh on this device (no local data to show) and the
 * API has — or plausibly has — data to download.
 */
async function planInitialSyncFor(userId: string, token: string): Promise<boolean> {
  const mirrorFile = path.join(syncDirectory(), syncMirrorFileName(userId));
  if (existsSync(mirrorFile)) return false;
  return probeRemoteData(new PremiumApiClient(activeApiUrl, token));
}

/**
 * No local workspace data is touched: the mirror starts empty (or resumes the
 * account's previous mirror) and is filled from the API by the sync engine.
 */
async function adoptSession(auth: {
  token: string;
  user: StoredPremiumSession["user"];
}): Promise<void> {
  if (!activeApiUrl) throw new Error("No API address is configured.");
  const next: StoredPremiumSession = {
    apiUrl: activeApiUrl,
    token: auth.token,
    user: auth.user,
  };
  savePremiumSession(next);
  session = next;
  premiumClient = new PremiumApiClient(activeApiUrl, auth.token);
  entitlementCache.invalidate();
  syncEngine.disconnect();
  startRealtimeEvents();
  try {
    await switchWorkspace(next.user);
  } catch (error) {
    // Do not leave a stored session whose workspace could not be opened.
    clearPremiumSession();
    session = null;
    premiumClient = null;
    throw error;
  }
}

// The account's mirror file stays on disk so signing in again resumes where it
// left off.
async function disconnectSession(): Promise<void> {
  if (premiumClient) {
    try {
      await premiumClient.logout();
    } catch (error) {
      log(`[premium] logout request failed: ${String(error)}`);
    }
  }
  expireSession();
  await syncEngine.idle();
  await switchWorkspace(null);
}

/**
 * Ordering matters:
 * 1. Stop new sync cycles and let the current one drain.
 * 2. Delete the remote account, which cascades sessions and all cloud data.
 * 3. Clear the local token and switch the local API back to `masar.db`.
 * 4. Delete the per-account mirror and its SQLite sidecar files.
 *
 * The separate offline local workspace is deliberately untouched. If a local
 * cleanup step fails after the remote deletion succeeded, the account is still
 * gone; the caller receives a warning instead of a misleading failure.
 */
async function deletePremiumAccount(confirmation: string): Promise<AccountDeletionResult> {
  if (confirmation !== DELETE_ACCOUNT_PHRASE) {
    throw new Error(`Type "${DELETE_ACCOUNT_PHRASE}" exactly to confirm.`);
  }
  const currentSession = session;
  const client = premiumClient;
  if (!currentSession || !client) {
    throw new Error("Sign in before deleting your account.");
  }
  if (deletingPremiumAccount) {
    throw new Error("Account deletion is already in progress.");
  }

  deletingPremiumAccount = true;
  try {
    await syncEngine.idle();
    await client.deleteAccount(confirmation);
  } catch (error) {
    deletingPremiumAccount = false;
    throw error;
  }

  expireSession();

  let cleanupWarning: string | null = null;
  try {
    // The renderer is reloaded when the local API switches databases. Use a
    // query flag so the success notice survives that reload.
    await switchWorkspace(null, "/account?deleted=1");
  } catch (error) {
    cleanupWarning =
      "Your account was deleted, but Masar could not reopen the local workspace. Restart the app before continuing.";
    log(`[premium] could not switch to the local workspace after deletion: ${String(error)}`);
  }

  try {
    const removed = removeSyncMirrorFiles(syncDirectory(), currentSession.user.id);
    log(`[premium] removed ${removed.length} mirror file(s) for ${currentSession.user.id}`);
  } catch (error) {
    if (!cleanupWarning) {
      cleanupWarning =
        "Your account was deleted, but the local synced copy could not be removed. Restart the app and try again.";
    }
    log(`[premium] could not remove the sync mirror: ${String(error)}`);
  }

  deletingPremiumAccount = false;
  if (cleanupWarning && mainWindow && !mainWindow.isDestroyed()) {
    void dialog
      .showMessageBox(mainWindow, {
        type: "warning",
        title: "Account deleted",
        message: cleanupWarning,
        buttons: ["OK"],
      })
      .catch((error) => {
        log(`[premium] could not show the deletion cleanup warning: ${String(error)}`);
      });
  }
  return { status: await getPremiumStatus(), cleanupWarning };
}

async function importLocalWorkspace(): Promise<{ boards: number; tasks: number }> {
  if (!session) throw new Error("Sign in to premium sync first.");
  const apiOrigin = localApiOrigin;
  if (!apiOrigin) throw new Error("The local workspace is not available.");
  const response = await fetch(`${apiOrigin}/api/sync/import-local`, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error: unknown }).error)
        : `Could not import the local workspace (${response.status}).`;
    throw new Error(message);
  }
  return payload as { boards: number; tasks: number };
}

/** The local API adapter the restore orchestrator posts through. */
const restoreLocalApi: LocalApi = {
  request: <T>(
    requestPath: string,
    init?: { method?: string; body?: unknown; timeoutMs?: number },
  ) => requestLocalApi<T>(requestPath, init),
};

function backupTimestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function showSaveDialogFor(
  options: Electron.SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return dialog.showSaveDialog(mainWindow, options);
  }
  return dialog.showSaveDialog(options);
}

async function showOpenDialogFor(
  options: Electron.OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return dialog.showOpenDialog(mainWindow, options);
  }
  return dialog.showOpenDialog(options);
}

/**
 * Export the active workspace to a user-chosen JSON file. The local API owns
 * the database, so the backup document is fetched over HTTP and written
 * verbatim.
 */
async function exportBackup(): Promise<BackupExportResult> {
  const apiOrigin = localApiOrigin || origin;
  if (!apiOrigin) throw new Error("The local workspace is not available.");
  const response = await fetch(`${apiOrigin}/api/backup/export`, {
    signal: AbortSignal.timeout(120_000),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error: unknown }).error)
        : `Could not export the workspace (${response.status}).`;
    throw new Error(message);
  }
  const text = JSON.stringify(payload);
  const defaultPath = path.join(app.getPath("documents"), `masar-backup-${backupTimestamp()}.json`);
  const result = await showSaveDialogFor({
    title: "Export Masar backup",
    defaultPath,
    filters: [{ name: "Masar backup", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await writeFile(result.filePath, text, "utf8");
  return { canceled: false, filePath: result.filePath, bytes: Buffer.byteLength(text, "utf8") };
}

/**
 * Read and validate a user-chosen backup file. The parsed backup is held in
 * memory until the user confirms the restore, so the file bytes never travel
 * through the renderer.
 */
async function inspectBackup(): Promise<BackupInspectionResult> {
  const result = await showOpenDialogFor({
    title: "Choose a Masar backup",
    properties: ["openFile"],
    filters: [{ name: "Masar backup", extensions: ["json"] }],
  });
  if (result.canceled || result.filePaths.length === 0) return { canceled: true };
  const filePath = result.filePaths[0]!;

  const info = await stat(filePath);
  const limit = maxBackupBytes();
  if (info.size > limit) {
    throw new Error(
      `This backup file is too large (${Math.round(limit / 1024 / 1024)} MiB limit).`,
    );
  }

  const text = await readFile(filePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("This file is not a valid Masar backup.");
  }

  let backup: BackupFile;
  try {
    backup = parseBackup(parsed);
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : "This file is not a valid Masar backup.",
    );
  }

  pendingBackup = {
    handle: randomUUID(),
    fileName: path.basename(filePath),
    exportedAt: backup.exportedAt,
    backup,
  };
  return {
    canceled: false,
    handle: pendingBackup.handle,
    fileName: pendingBackup.fileName,
    exportedAt: pendingBackup.exportedAt,
    summary: summarizeBackup(backup),
  };
}

interface StoredCloudRecovery {
  kind: "masar-cloud-recovery";
  version: 1;
  snapshotId: string | null;
  scope: string;
  createdAt: string;
  backup: unknown;
}

function cloudRecoveryPath(userId: string): string {
  const safe = userId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "account";
  return path.join(recoveryDirectory(), `cloud-${safe}.json`);
}

/**
 * Keep a local copy of the server-side pre-restore snapshot. Best-effort: a
 * download or disk failure must not abort a restore that is already safe on
 * the server, and the failure is logged for diagnostics.
 */
async function saveCloudRecoveryCopy(cloud: CloudRestoreResult): Promise<void> {
  const currentSession = session;
  const client = premiumClient;
  if (!currentSession || !client || !cloud.snapshotId) return;
  try {
    const snapshot = await client.getRestoreSnapshot(cloud.snapshotId);
    const filePath = cloudRecoveryPath(currentSession.user.id);
    mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${randomUUID()}.tmp`;
    const payload: StoredCloudRecovery = {
      kind: "masar-cloud-recovery",
      version: 1,
      snapshotId: cloud.snapshotId,
      scope: currentSession.user.id,
      createdAt: snapshot.createdAt,
      backup: snapshot.backup,
    };
    await writeFile(tempPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    try {
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    log(`[backup] could not save the cloud recovery snapshot locally: ${String(error)}`);
  }
}

async function readCloudRecoveryCopy(
  userId: string,
): Promise<{ backup: BackupFile; snapshotId: string | null } | null> {
  let text: string;
  try {
    text = await readFile(cloudRecoveryPath(userId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The saved recovery copy for this account is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The saved recovery copy for this account is malformed.");
  }
  const record = parsed as Record<string, unknown>;
  if (record.kind !== "masar-cloud-recovery" || record.version !== 1) {
    throw new Error("The saved recovery copy for this account is not recognised.");
  }
  if (typeof record.scope !== "string" || record.scope !== userId) {
    throw new Error("The saved recovery copy belongs to a different account.");
  }
  if (typeof record.createdAt !== "string") {
    throw new Error("The saved recovery copy for this account is malformed.");
  }
  let backup: BackupFile;
  try {
    backup = parseBackup(record.backup);
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `The saved recovery copy is invalid: ${error.message}`
        : "The saved recovery copy is invalid.",
    );
  }
  return {
    backup,
    snapshotId: typeof record.snapshotId === "string" ? record.snapshotId : null,
  };
}

/**
 * Pause sync (and hide the premium client from the sync engine) for the whole
 * restore so no interval, debounce or manual sync can interleave, then wait
 * for an already-running cycle to finish.
 */
function withRestorePause<T>(action: () => Promise<T>): Promise<T> {
  return withSyncPause(
    (paused) => {
      restoringWorkspace = paused;
    },
    () => syncEngine.idle(),
    action,
  );
}

/**
 * Restore a previously inspected backup. Offline (signed out) the local
 * workspace is replaced; online (signed in) the cloud workspace is replaced
 * first and the local mirror follows, so both sides converge on the backup.
 */
async function restoreBackupFromHandle(handle: unknown): Promise<BackupRestoreResult> {
  if (typeof handle !== "string" || !pendingBackup || pendingBackup.handle !== handle) {
    throw new Error("Choose a backup file first.");
  }
  const backup = pendingBackup.backup;
  const summary = summarizeBackup(backup);
  const online = Boolean(session && premiumClient);

  if (online) {
    // Fail before touching the cloud or the local mirror. Cloud sync cannot
    // accept oversized embedded free-workspace images reliably.
    assertNoEmbeddedImagesForOnlineRestore(backup);
    const pendingJournal = await getRestoreJournalStore()
      .load()
      .catch(() => null);
    if (pendingJournal) {
      if (pendingJournal.userId !== session!.user.id) {
        throw new Error(
          "A previous import for a different account has not finished. Sign in to that account to finish or recover it before starting another import.",
        );
      }
      throw new Error(
        "A previous import has not finished yet. Use “Restore previous workspace” or retry it before starting another import.",
      );
    }
  }

  const result = await withRestorePause<BackupRestoreResult>(async () => {
    if (!session || !premiumClient) {
      await restoreLocalWorkspaceOnly(backup, restoreLocalApi);
      return { mode: "offline", summary, cleanupWarning: null, recoveryAction: null };
    }

    try {
      await restoreCloudAndLocal(premiumClient, backup, restoreLocalApi, {
        userId: session.user.id,
        purpose: "restore",
        journal: getRestoreJournalStore(),
        onCloudRestored: (cloud) => saveCloudRecoveryCopy(cloud),
      });
    } catch (error) {
      if (error instanceof LocalRestoreAfterCloudError) {
        log(`[backup] cloud restore incomplete: ${String(error.cause ?? error.message)}`);
        const persisted = await getRestoreJournalStore()
          .load()
          .catch(() => null);
        const canUndo = Boolean(
          error.cloud &&
          persisted?.phase === "cloud-restored" &&
          persisted.purpose === "restore" &&
          persisted.cloud?.snapshotId,
        );
        if (canUndo) {
          return {
            mode: "online",
            summary,
            cleanupWarning:
              "The cloud workspace was imported, but this device's local copy could not be updated. Restore the previous workspace to undo the cloud import, or import the export file again once the issue is resolved.",
            recoveryAction: "restore-previous",
          };
        }
        if (error.cloud) {
          return {
            mode: "online",
            summary,
            cleanupWarning:
              "The cloud workspace was imported, but the result could not be saved on this device. Retry to finish the import safely without repeating it.",
            recoveryAction: "retry",
          };
        }
        return {
          mode: "online",
          summary,
          cleanupWarning:
            "Masar could not read the sync server's response, so the cloud workspace may have been imported. Retry the import to finish safely.",
          recoveryAction: "retry",
        };
      }
      throw error;
    }
    return { mode: "online", summary, cleanupWarning: null, recoveryAction: null };
  });

  if (result.mode === "online" && !result.cleanupWarning) {
    void syncEngine.syncNow("restore");
  }
  return result;
}

/**
 * One-click recovery:
 * - A pending journal in `cloud-restored` state is undone by downloading the
 *   server snapshot of the previous cloud workspace and restoring it.
 * - A `cloud-pending` journal (ambiguous response) is retried with its
 *   original idempotency key.
 * - Otherwise, for a synced account, the saved local copy of the server
 *   snapshot restores the previous cloud and local workspace.
 * - Offline, the local API restores the latest automatic recovery snapshot.
 */
async function recoverWorkspace(): Promise<BackupRecoverResult> {
  return withRestorePause(async () => {
    const journal = await getRestoreJournalStore()
      .load()
      .catch(() => null);

    if (session && premiumClient) {
      const currentSession = session;
      const client = premiumClient;
      const userId = currentSession.user.id;
      if (journal) {
        if (journal.userId !== userId) {
          throw new Error(
            "The pending import belongs to a different account. Sign in to that account to recover it.",
          );
        }
        const canUndoCloud =
          journal.phase === "cloud-restored" &&
          journal.purpose === "restore" &&
          Boolean(journal.cloud?.snapshotId);
        if (!canUndoCloud) {
          // Either the cloud request was ambiguous (retry it with the same
          // idempotency key) or an earlier recovery undo only needs its local
          // apply finished.
          const resumed = await resumeOnlineRestore(client, restoreLocalApi, {
            userId,
            journal: getRestoreJournalStore(),
            onCloudRestored: (cloud) => saveCloudRecoveryCopy(cloud),
          });
          if (resumed) {
            return {
              summary: summarizeBackup(parseBackup(journal.backup)),
              recovered: "cloud",
            };
          }
        } else {
          const snapshotId = journal.cloud!.snapshotId!;
          let backup: BackupFile;
          try {
            const snapshot = await client.getRestoreSnapshot(snapshotId);
            backup = parseBackup(snapshot.backup);
          } catch (error) {
            // The snapshot is downloaded best-effort right after a restore.
            // If the server copy is unreachable, the matching local copy still
            // lets the user undo the cloud restore.
            const copy = await readCloudRecoveryCopy(userId).catch(() => null);
            if (!copy || copy.snapshotId !== snapshotId) {
              throw new Error(
                `Could not download the previous cloud workspace snapshot: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            }
            backup = copy.backup;
          }
          await restoreCloudAndLocal(client, backup, restoreLocalApi, {
            userId,
            purpose: "recovery",
            journal: getRestoreJournalStore(),
            onCloudRestored: (cloud) => saveCloudRecoveryCopy(cloud),
          });
          return { summary: summarizeBackup(backup), recovered: "cloud" };
        }
      }

      const copy = await readCloudRecoveryCopy(userId);
      if (!copy) {
        throw new Error("No previous workspace recovery copy is available for this account.");
      }
      await restoreCloudAndLocal(client, copy.backup, restoreLocalApi, {
        userId,
        purpose: "recovery",
        journal: getRestoreJournalStore(),
        onCloudRestored: (cloud) => saveCloudRecoveryCopy(cloud),
      });
      return { summary: summarizeBackup(copy.backup), recovered: "cloud" };
    }

    if (journal) {
      throw new Error(
        "A workspace import for your synced account has not finished. Sign in to that account to finish or recover it.",
      );
    }

    const result = await requestLocalApi<{ summary: BackupRecoverResult["summary"] }>(
      "/api/backup/recover",
      { method: "POST", timeoutMs: 120_000 },
    );
    return { summary: result.summary, recovered: "local" };
  });
}

/**
 * Finish an online restore that was interrupted between the cloud call and
 * the local apply (or whose cloud response was lost) before the UI opens.
 * Returns a warning message when recovery still needs attention.
 */
async function resumePendingRestoreOnStartup(): Promise<string | null> {
  if (!session || !premiumClient) return null;
  const journal = await getRestoreJournalStore()
    .load()
    .catch(() => null);
  if (!journal) return null;
  if (journal.userId !== session.user.id) return null;

  const currentSession = session;
  const client = premiumClient;
  try {
    await withRestorePause(async () => {
      const resumed = await resumeOnlineRestore(client, restoreLocalApi, {
        userId: currentSession.user.id,
        journal: getRestoreJournalStore(),
        onCloudRestored: (cloud) => saveCloudRecoveryCopy(cloud),
      });
      if (resumed) log("[backup] completed a pending workspace restore after restart");
    });
    return null;
  } catch (error) {
    log(`[backup] could not resume the pending restore: ${String(error)}`);
    if (error instanceof LocalRestoreAfterCloudError) {
      return error.cloud
        ? "The cloud workspace was imported, but this device's local copy could not be updated. Open Settings → Import & Export to recover the previous workspace."
        : "A workspace import could not be confirmed. Open Settings → Import & Export to retry it safely.";
    }
    return `A pending workspace restore could not be completed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
}

async function requestLocalApi<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const apiOrigin = localApiOrigin || origin;
  if (!apiOrigin) throw new Error("The local workspace is not available.");
  const response = await fetch(`${apiOrigin}${path}`, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? {} : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error: unknown }).error)
        : `Local request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

/**
 * Resolve one conflict with an explicit user choice. The server is marked
 * first so the conflict inbox stops returning it; the local apply is
 * idempotent and can be retried if the process dies in between.
 */
async function resolveSyncConflict(conflictId: string, choice: "cloud" | "local"): Promise<void> {
  const client = requireClient();
  const detail = await client.resolveConflict(conflictId, choice);
  if (choice === "cloud") {
    await requestLocalApi(`/api/sync/conflicts/${encodeURIComponent(conflictId)}/apply-cloud`, {
      method: "POST",
      body: { current: detail.current },
    });
  } else {
    await requestLocalApi(`/api/sync/conflicts/${encodeURIComponent(conflictId)}/keep-local`, {
      method: "POST",
      body: {
        revision: detail.current?.revision ?? detail.conflict.revision,
      },
    });
  }
  void syncEngine.syncNow("conflict-resolution");
}

function requireDeletionConfirmation(value: unknown): string {
  if (typeof value !== "string" || value !== DELETE_ACCOUNT_PHRASE) {
    throw new Error(`Type "${DELETE_ACCOUNT_PHRASE}" exactly to confirm.`);
  }
  return value;
}

function registerIpc(): void {
  ipcMain.handle("masar:get-state", (): DesktopState => ({
    isDesktop: true,
    mode: "local",
    version: app.getVersion(),
  }));

  ipcMain.on("masar:get-theme", (event) => {
    event.returnValue = readThemePreference();
  });

  // Synchronous so the renderer can paint the persisted sidebar state before
  // first render, mirroring `masar:get-theme`.
  ipcMain.on("masar:get-sidebar-state", (event) => {
    event.returnValue = readSidebarState();
  });

  // Synchronous so boards restore their persisted sort preference before first
  // render, mirroring `masar:get-sidebar-state`.
  ipcMain.on("masar:get-board-sorts", (event) => {
    event.returnValue = readBoardSorts();
  });

  // Synchronous so the sidebar can decide (before first render) whether to
  // show the notification entry for the signed-in account. Login and logout
  // both reload the window, so the preload always reads the fresh session.
  ipcMain.on("masar:get-auth", (event) => {
    event.returnValue = Boolean(session);
  });

  ipcMain.handle("masar:set-theme", (_event, value: unknown) => {
    if (value !== "light" && value !== "dark" && value !== "system") {
      throw new Error("Invalid theme preference.");
    }
    const theme: ThemePreference = value;
    writeThemePreference(theme);
    nativeTheme.themeSource = theme;
    syncWindowOverlay();
    return theme;
  });

  ipcMain.handle("masar:set-sidebar-state", (_event, patch: unknown) => {
    writeSidebarState(patch);
  });

  ipcMain.handle("masar:set-board-sort", (_event, boardId: unknown, preference: unknown) => {
    writeBoardSort(boardId, preference);
  });

  ipcMain.handle("masar:get-premium-status", () => getPremiumStatus());
  ipcMain.handle("masar:get-sync-status", () => getSyncStatus());

  ipcMain.handle("masar:premium-login", async (_event, input: unknown) => {
    const credentials = parseCredentials(input);
    const client = new PremiumApiClient(activeApiUrl, null);
    const auth = await client.login(credentials.email, credentials.password);
    const initialSync = await planInitialSyncFor(auth.user.id, auth.token);
    await adoptSession(auth);
    syncEngine.setInitialSync(initialSync);
    void syncEngine.syncNow("login");
    return getPremiumStatus();
  });

  ipcMain.handle("masar:premium-register", async (_event, input: unknown) => {
    const registration = parseRegistration(input);
    const client = new PremiumApiClient(activeApiUrl, null);
    const auth = await client.register(
      registration.name,
      registration.email,
      registration.password,
    );
    const initialSync = await planInitialSyncFor(auth.user.id, auth.token);
    await adoptSession(auth);
    syncEngine.setInitialSync(initialSync);
    void syncEngine.syncNow("register");
    return getPremiumStatus();
  });

  ipcMain.handle("masar:premium-request-password-reset", async (_event, input: unknown) => {
    const email = parseEmail(input);
    const client = new PremiumApiClient(activeApiUrl, null);
    return client.requestPasswordReset(email);
  });

  ipcMain.handle("masar:premium-logout", async () => {
    await disconnectSession();
    return getPremiumStatus();
  });

  ipcMain.handle("masar:premium-delete-account", async (_event, input: unknown) => {
    const confirmation = requireDeletionConfirmation(input);
    return deletePremiumAccount(confirmation);
  });

  ipcMain.handle("masar:import-local", async () => {
    const result = await importLocalWorkspace();
    void syncEngine.syncNow("import");
    return result;
  });

  ipcMain.handle("masar:export-backup", async () => exportBackup());

  ipcMain.handle("masar:inspect-backup", async () => inspectBackup());

  ipcMain.handle("masar:restore-backup", async (_event, handle: unknown) => {
    const result = await restoreBackupFromHandle(handle);
    // A warning stays in the renderer so the user can trigger the one-click
    // recovery action there. Only a fully complete restore reloads into the
    // query-flagged success page.
    if (result.cleanupWarning) return result;
    if (mainWindow && !mainWindow.isDestroyed()) {
      startUrl = rendererUrl("/account?restored=1");
      void mainWindow.loadURL(startUrl).catch((error) => {
        log(`[backup] could not reload after restore: ${String(error)}`);
      });
    }
    return result;
  });

  ipcMain.handle("masar:recover-workspace", async () => {
    const result = await recoverWorkspace();
    if (mainWindow && !mainWindow.isDestroyed()) {
      startUrl = rendererUrl("/account?recovered=1");
      void mainWindow.loadURL(startUrl).catch((error) => {
        log(`[backup] could not reload after recovery: ${String(error)}`);
      });
    }
    return result;
  });

  ipcMain.handle("masar:start-checkout", async () => {
    const result = await requireClient().startCheckout();
    const url = new URL(result.url);
    if (url.protocol !== "https:") throw new Error("Billing returned an insecure URL.");
    await shell.openExternal(url.toString());
    return result;
  });

  ipcMain.handle("masar:open-portal", async () => {
    const result = await requireClient().openPortal();
    const url = new URL(result.url);
    if (url.protocol !== "https:") throw new Error("Billing returned an insecure URL.");
    await shell.openExternal(url.toString());
    return result;
  });

  ipcMain.handle("masar:refresh-billing", async () => {
    const client = requireClient();
    const billing = await client.refreshBilling();
    if (billing.entitlement.entitled) void syncEngine.syncNow("billing-refresh");
    return getPremiumStatus();
  });

  ipcMain.handle("masar:sync-now", async () => {
    if (!session) return getSyncStatus();
    return syncEngine.syncNow("manual");
  });

  ipcMain.handle("masar:dismiss-initial-sync", () => {
    syncEngine.dismissInitialSync();
  });

  ipcMain.handle("masar:resolve-sync-conflict", async (_event, input: unknown) => {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid conflict resolution.");
    }
    const record = input as Record<string, unknown>;
    const conflictId = requireTrimmedString(record.conflictId, "Conflict", 120);
    if (record.choice !== "cloud" && record.choice !== "local") {
      throw new Error("Choose which version to keep.");
    }
    await resolveSyncConflict(conflictId, record.choice);
  });

  ipcMain.handle("masar:notify-data-change", () => {
    syncEngine.notifyDataChanged();
  });
}

app.on("before-quit", () => {
  shuttingDown = true;
  syncEngine.stop();
});

// A second process sharing the same mirror would run a second sync engine with
// the same device id, producing overlapping pushes and ack races. Only one
// process may own the local database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  registerLifecycle({
    getServer: () => server,
    createWindow,
    hasWindow: () => mainWindow !== null,
  });

  void app.whenReady().then(async () => {
    app.setAppUserModelId(APP_USER_MODEL_ID);
    log("[boot] app ready");
    try {
      nativeTheme.themeSource = readThemePreference();
      if (process.platform !== "darwin") {
        // The overlay colours follow the resolved theme, including OS theme
        // flips while the preference is "system".
        nativeTheme.on("updated", syncWindowOverlay);
      }
      registerIpc();
      installAppMenu();
      await bootstrap();
    } catch (error) {
      fatal("Masar failed to start", error instanceof Error ? error.message : String(error));
    }
  });
}

process.on("uncaughtException", (error) =>
  log(`[process] uncaughtException: ${error.stack ?? error.message}`),
);
process.on("unhandledRejection", (reason) =>
  log(`[process] unhandledRejection: ${String(reason)}`),
);
