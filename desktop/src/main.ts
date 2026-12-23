import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, shell } from "electron";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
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
  BackupRestoreResult,
} from "../../src/lib/desktop-bridge";
import {
  maxBackupBytes,
  parseBackup,
  summarizeBackup,
  type BackupFile,
} from "../../src/backup/format";
import { installAppMenu } from "./menu";
import { registerLifecycle } from "./lifecycle";
import { databaseUrl, logFile, rendererDir, syncDatabaseUrl, syncDirectory } from "./paths";
import { PremiumApiClient, PremiumApiError } from "./premium/client";
import { removeSyncMirrorFiles } from "./premium/local-data";
import {
  LocalRestoreAfterCloudError,
  restoreCloudAndLocal,
  restoreLocalWorkspaceOnly,
  type LocalApi,
} from "./premium/restore";
import { SyncEngine } from "./premium/sync-engine";
import {
  clearPremiumSession,
  loadPremiumSession,
  savePremiumSession,
  type StoredPremiumSession,
} from "./premium/token-store";
import { readThemePreference, resolveApiUrl, writeThemePreference } from "./settings";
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

const syncEngine = new SyncEngine({
  getClient: () => (deletingPremiumAccount ? null : premiumClient),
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
    const billing = await client.entitlement();
    return {
      connected: true,
      user: currentSession.user,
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
    };
  }
  return syncEngine.getStatus();
}

function createWindow(): void {
  if (mainWindow || !origin) return;
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 720,
    minHeight: 480,
    show: false,
    titleBarStyle: "default",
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
    NODE_ENV: "production",
    ...(syncUser
      ? {
          MASAR_SYNC_SCOPE: syncUser.id,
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
    createWindow();
    syncEngine.start();
    if (session) void syncEngine.syncNow("startup");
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

  startUrl = origin;
  createWindow();
  watchServerExit(server!);
  syncEngine.start();
  if (session) void syncEngine.syncNow("startup");
}

function requireClient(): PremiumApiClient {
  if (!premiumClient) {
    throw new Error("Sign in to premium sync first.");
  }
  return premiumClient;
}

function expireSession(): void {
  clearPremiumSession();
  session = null;
  premiumClient = null;
  syncEngine.disconnect();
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
  syncEngine.disconnect();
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

  // Stop new sync cycles and let the current one drain so the mirror and the
  // cloud cannot change while the restore runs.
  await syncEngine.idle();

  if (!session || !premiumClient) {
    await restoreLocalWorkspaceOnly(backup, restoreLocalApi);
    return { mode: "offline", summary, cleanupWarning: null };
  }

  try {
    await restoreCloudAndLocal(premiumClient, backup, restoreLocalApi);
  } catch (error) {
    if (error instanceof LocalRestoreAfterCloudError) {
      log(`[backup] cloud restored but local mirror failed: ${String(error.cause)}`);
      return { mode: "online", summary, cleanupWarning: error.message };
    }
    throw error;
  }

  void syncEngine.syncNow("restore");
  return { mode: "online", summary, cleanupWarning: null };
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

  ipcMain.handle("masar:set-theme", (_event, value: unknown) => {
    if (value !== "light" && value !== "dark" && value !== "system") {
      throw new Error("Invalid theme preference.");
    }
    const theme: ThemePreference = value;
    writeThemePreference(theme);
    nativeTheme.themeSource = theme;
    return theme;
  });

  ipcMain.handle("masar:get-premium-status", () => getPremiumStatus());
  ipcMain.handle("masar:get-sync-status", () => getSyncStatus());

  ipcMain.handle("masar:premium-login", async (_event, input: unknown) => {
    const credentials = parseCredentials(input);
    const client = new PremiumApiClient(activeApiUrl, null);
    const auth = await client.login(credentials.email, credentials.password);
    await adoptSession(auth);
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
    await adoptSession(auth);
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
    if (result.cleanupWarning && mainWindow && !mainWindow.isDestroyed()) {
      // The cloud workspace was replaced but the local mirror could not be.
      // Surface the warning without navigating, mirroring account deletion.
      await dialog
        .showMessageBox(mainWindow, {
          type: "warning",
          title: "Workspace restored",
          message: result.cleanupWarning,
          buttons: ["OK"],
        })
        .catch((error) => {
          log(`[backup] could not show the restore warning: ${String(error)}`);
        });
      return result;
    }
    // Reload into a query-flagged page so the success notice survives the
    // fresh workspace state, like the `?deleted=1` account deletion flow.
    if (mainWindow && !mainWindow.isDestroyed()) {
      startUrl = rendererUrl("/account?restored=1");
      void mainWindow.loadURL(startUrl).catch((error) => {
        log(`[backup] could not reload after restore: ${String(error)}`);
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
