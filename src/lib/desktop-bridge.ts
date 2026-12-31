import type {
  AccountDeletionResult,
  PasswordResetRequestResult,
  PremiumCredentials,
  PremiumRegistration,
  PremiumStatus,
  SyncStatus,
} from "./premium-types";
import type { TaskSort } from "./constants";
import type { SortDirection } from "./task-utils";

export type ThemePreference = "light" | "dark" | "system";

/** Per-board task sort preference, persisted across desktop launches. */
export interface BoardSortPreference {
  sort: TaskSort;
  sortDirection: SortDirection;
}

/** Collapsed navigation-tree ids and rail mode, persisted across desktop launches. */
export interface SidebarState {
  collapsedProjects: string[];
  collapsedFolders: string[];
  railCollapsed: boolean;
}

/** Partial update; the main process merges each present field into the stored state. */
export type SidebarStatePatch = Partial<SidebarState>;

export interface DesktopState {
  isDesktop: true;
  mode: "local";
  version: string;
}

export interface BackupSummaryView {
  projects: number;
  folders: number;
  boards: number;
  columns: number;
  labels: number;
  tasks: number;
  taskLabels: number;
  taskDependencies: number;
  subtasks: number;
  comments: number;
  taskImages: number;
  whiteboards: number;
  notes: number;
}

export type BackupExportResult =
  { canceled: true } | { canceled: false; filePath: string; bytes: number };

export type BackupInspectionResult =
  | { canceled: true }
  | {
      canceled: false;
      handle: string;
      fileName: string;
      exportedAt: string;
      summary: BackupSummaryView;
    };

export interface BackupRestoreResult {
  mode: "offline" | "online";
  summary: BackupSummaryView;
  /**
   * Set when the cloud workspace was restored (or may have been restored) but
   * the local copy could not be updated, mirroring the account deletion
   * cleanup warning.
   */
  cleanupWarning: string | null;
  /**
   * One-click recovery offered alongside `cleanupWarning`: either undo the
   * cloud restore from the server snapshot, or retry an ambiguous restore via
   * its idempotency key.
   */
  recoveryAction: "restore-previous" | "retry" | null;
}

export interface BackupRecoverResult {
  summary: BackupSummaryView;
  recovered: "local" | "cloud";
}

export interface MasarDesktopBridge {
  /** Synchronous startup value so the correct theme paints immediately. */
  initialTheme: ThemePreference;
  /**
   * Synchronous startup value: whether a premium session (stored credentials)
   * existed when the window loaded. Lets the sidebar render deterministically
   * — the notification entry appears for signed-in accounts without waiting
   * for any async collaboration or status fetch.
   */
  initialAuthenticated: boolean;
  /** Synchronous startup value so the sidebar restores its state without a flash. */
  initialSidebarState: SidebarState;
  /** Synchronous startup value so boards restore their sort preferences without a flash. */
  initialBoardSorts: Record<string, BoardSortPreference>;
  /** Synchronous startup value identifying the OS, for platform-specific chrome. */
  platform: NodeJS.Platform;
  setTheme(theme: ThemePreference): Promise<ThemePreference>;
  setSidebarState(patch: SidebarStatePatch): Promise<void>;
  /** Persist one board's task sort preference across desktop launches. */
  setBoardSort(boardId: string, preference: BoardSortPreference): Promise<void>;
  getState(): Promise<DesktopState>;
  getPremiumStatus(): Promise<PremiumStatus>;
  login(input: PremiumCredentials): Promise<PremiumStatus>;
  register(input: PremiumRegistration): Promise<PremiumStatus>;
  /** Never reveals whether an account exists. */
  requestPasswordReset(email: string): Promise<PasswordResetRequestResult>;
  logout(): Promise<PremiumStatus>;
  deleteAccount(confirmation: string): Promise<AccountDeletionResult>;
  startCheckout(): Promise<{ url: string }>;
  openPortal(): Promise<{ url: string }>;
  refreshBilling(): Promise<PremiumStatus>;
  syncNow(): Promise<SyncStatus>;
  getSyncStatus(): Promise<SyncStatus>;
  /**
   * Leave the full-screen initial-sync gate without stopping the in-flight
   * cycle. Clears the flag in the main process so the gate cannot reappear
   * (including after a window reload); sync continues in the background.
   */
  dismissInitialSync(): Promise<void>;
  resolveSyncConflict(conflictId: string, choice: "cloud" | "local"): Promise<void>;
  /** Explicit one-way copy of the local workspace into the premium account. */
  importLocalWorkspace(): Promise<{ boards: number; tasks: number; dependencies: number }>;
  /**
   * Write a backup of the active workspace to a user-chosen file.
   * Resolves to `{ canceled: true }` when the save dialog is dismissed.
   */
  exportBackup(): Promise<BackupExportResult>;
  /**
   * Let the user pick a backup file and validate it. The returned handle is
   * used by `restoreBackup`; only one pending backup is kept at a time.
   */
  inspectBackup(): Promise<BackupInspectionResult>;
  /** Restore the previously inspected backup into the active workspace. */
  restoreBackup(handle: string): Promise<BackupRestoreResult>;
  /**
   * Restore the automatic pre-restore recovery snapshot. For a synced account
   * this also restores the previous cloud workspace from its snapshot.
   */
  recoverWorkspace(): Promise<BackupRecoverResult>;
  notifyDataChanged(): Promise<void>;
  onSyncStatus(listener: (status: SyncStatus) => void): () => void;
  /** Fired when the premium API pushed a realtime collaboration event. */
  onNotification(listener: () => void): () => void;
  /**
   * Fired when this account's membership in a shared project changed (role
   * change, invitation, removal). The renderer refreshes the project's
   * membership cache so permission state never goes stale.
   */
  onMembershipChanged(listener: (event: { projectId: string | null }) => void): () => void;
  /**
   * Fired when a collaborator's profile changed (picture or identity). The
   * renderer refreshes every shared project's assignment directory so avatars
   * update without reassignment or restart.
   */
  onProfileChanged(listener: (event: { userId: string }) => void): () => void;
}

declare global {
  interface Window {
    masarDesktop?: MasarDesktopBridge;
  }
}
