/**
 * Exact phrase a user must type before the account deletion action becomes
 * available. The desktop UI, Electron main process and API all check the same
 * literal independently.
 */
export const DELETE_ACCOUNT_PHRASE = "DELETE";

export interface PremiumUser {
  id: string;
  name: string;
  email: string;
  /**
   * Profile picture path from the premium API (`/v1/images/<imageId>`) or
   * null. The renderer rewrites it to the local image proxy.
   */
  imageUrl: string | null;
}

export interface EntitlementView {
  entitled: boolean;
  reason:
    | "none"
    | "trialing"
    | "active"
    | "canceling"
    | "payment_issue"
    | "expired"
    | "canceled"
    | "incomplete"
    | "paused";
  status: string | null;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

export interface PremiumSubscriptionView {
  planName: string | null;
  amount: number | null;
  currency: string | null;
  interval: string | null;
  status: string;
  currentPeriodEnd: string | null;
  trialStart: string | null;
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
}

export interface PremiumStatus {
  connected: boolean;
  user: PremiumUser | null;
  entitlement: EntitlementView | null;
  subscription: PremiumSubscriptionView | null;
  billingConfigured: boolean;
  error: string | null;
}

export interface PasswordResetRequestResult {
  /** Deliberately generic so the UI cannot reveal whether an account exists. */
  message: string;
}

export interface AccountDeletionResult {
  status: PremiumStatus;
  /** Set when the remote deletion succeeded but local cleanup did not. */
  cleanupWarning: string | null;
}

export type SyncPhase = "disconnected" | "idle" | "syncing" | "error" | "subscription_required";

export interface SyncStatus {
  phase: SyncPhase;
  lastSyncedAt: string | null;
  pendingChanges: number;
  lastError: string | null;
  lastConflictCount: number;
  skippedChanges: number;
  /**
   * Changes rejected by the server in the most recent cycle because the
   * workspace lost access to the entity's project (membership revoked or role
   * demoted). The local rows stay in the database but were dropped from the
   * outbox; the UI surfaces a warning so silent divergence never goes unseen.
   */
  rejectedChanges: number;
  /**
   * True while the first sync of a freshly signed-in account has not yet
   * completed. Set by the sign-in flow when the account has (or may have)
   * remote data to download; cleared when a cycle completes, when the initial
   * sync is dismissed, or when the session is disconnected. Drives the
   * full-screen initial-sync gate in the renderer.
   */
  initialSync: boolean;
  /**
   * Project ids whose access was revoked by tombstones applied in the most
   * recent cycle. The renderer uses this to gate any open view of the
   * project and to prompt the user before navigating away.
   */
  revokedProjectIds: string[];
}

export interface PremiumCredentials {
  email: string;
  password: string;
}

export interface PremiumRegistration extends PremiumCredentials {
  name: string;
}
