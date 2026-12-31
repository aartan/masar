import { contextBridge, ipcRenderer } from "electron";

import type {
  AccountDeletionResult,
  PasswordResetRequestResult,
  PremiumCredentials,
  PremiumRegistration,
  PremiumStatus,
  SyncStatus,
} from "../../src/lib/premium-types";
import type {
  BackupExportResult,
  BackupInspectionResult,
  BackupRecoverResult,
  BackupRestoreResult,
  BoardSortPreference,
  DesktopState,
  SidebarState,
  SidebarStatePatch,
  ThemePreference,
} from "../../src/lib/desktop-bridge";
import { cleanError } from "./user-facing-error";

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (error) {
    throw cleanError(error);
  }
}

const initialTheme = ipcRenderer.sendSync("masar:get-theme") as ThemePreference;
const initialSidebarState = ipcRenderer.sendSync("masar:get-sidebar-state") as SidebarState;
const initialBoardSorts = ipcRenderer.sendSync("masar:get-board-sorts") as Record<
  string,
  BoardSortPreference
>;
const initialAuthenticated = ipcRenderer.sendSync("masar:get-auth") as boolean;

contextBridge.exposeInMainWorld("masarDesktop", {
  initialTheme,
  initialSidebarState,
  initialBoardSorts,
  initialAuthenticated,
  platform: process.platform,
  setTheme: (theme: ThemePreference) => invoke<ThemePreference>("masar:set-theme", theme),
  setSidebarState: (patch: SidebarStatePatch) => invoke<void>("masar:set-sidebar-state", patch),
  setBoardSort: (boardId: string, preference: BoardSortPreference) =>
    invoke<void>("masar:set-board-sort", boardId, preference),
  getState: () => invoke<DesktopState>("masar:get-state"),
  getPremiumStatus: () => invoke<PremiumStatus>("masar:get-premium-status"),
  login: (input: PremiumCredentials) => invoke<PremiumStatus>("masar:premium-login", input),
  register: (input: PremiumRegistration) => invoke<PremiumStatus>("masar:premium-register", input),
  requestPasswordReset: (email: string) =>
    invoke<PasswordResetRequestResult>("masar:premium-request-password-reset", email),
  logout: () => invoke<PremiumStatus>("masar:premium-logout"),
  deleteAccount: (confirmation: string) =>
    invoke<AccountDeletionResult>("masar:premium-delete-account", confirmation),
  startCheckout: () => invoke<{ url: string }>("masar:start-checkout"),
  openPortal: () => invoke<{ url: string }>("masar:open-portal"),
  refreshBilling: () => invoke<PremiumStatus>("masar:refresh-billing"),
  syncNow: () => invoke<SyncStatus>("masar:sync-now"),
  getSyncStatus: () => invoke<SyncStatus>("masar:get-sync-status"),
  dismissInitialSync: () => invoke<void>("masar:dismiss-initial-sync"),
  resolveSyncConflict: (conflictId: string, choice: "cloud" | "local") =>
    invoke<void>("masar:resolve-sync-conflict", { conflictId, choice }),
  importLocalWorkspace: () => invoke<{ boards: number; tasks: number }>("masar:import-local"),
  exportBackup: () => invoke<BackupExportResult>("masar:export-backup"),
  inspectBackup: () => invoke<BackupInspectionResult>("masar:inspect-backup"),
  restoreBackup: (handle: string) => invoke<BackupRestoreResult>("masar:restore-backup", handle),
  recoverWorkspace: () => invoke<BackupRecoverResult>("masar:recover-workspace"),
  notifyDataChanged: () => invoke<void>("masar:notify-data-change"),
  onSyncStatus: (listener: (status: SyncStatus) => void) => {
    const handler = (_event: unknown, status: SyncStatus) => listener(status);
    ipcRenderer.on("masar:sync-status", handler);
    return () => ipcRenderer.removeListener("masar:sync-status", handler);
  },
  onNotification: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("masar:notification", handler);
    return () => ipcRenderer.removeListener("masar:notification", handler);
  },
  onMembershipChanged: (listener: (event: { projectId: string | null }) => void) => {
    const handler = (_event: unknown, payload: { projectId: string | null }) => listener(payload);
    ipcRenderer.on("masar:membership-changed", handler);
    return () => ipcRenderer.removeListener("masar:membership-changed", handler);
  },
  onProfileChanged: (listener: (event: { userId: string }) => void) => {
    const handler = (_event: unknown, payload: { userId: string }) => listener(payload);
    ipcRenderer.on("masar:profile-changed", handler);
    return () => ipcRenderer.removeListener("masar:profile-changed", handler);
  },
});
