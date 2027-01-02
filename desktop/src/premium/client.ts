import type {
  EntitlementView,
  PremiumSubscriptionView,
  PremiumUser,
} from "../../../src/lib/premium-types";
import { normalizeApiUrl } from "../api-config";

export class PremiumApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly fieldErrors: Record<string, string> | null;
  /** Seconds the server asked the client to wait, when it sent `retry-after`. */
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    status: number,
    code: string | null = null,
    fieldErrors: Record<string, string> | null = null,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "PremiumApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AuthResponse {
  user: PremiumUser;
  token: string;
  expiresAt: string;
}

export interface BillingStatusResponse {
  entitlement: EntitlementView;
  subscription: PremiumSubscriptionView | null;
  billingConfigured: boolean;
}

export interface PushChange {
  entityType: string;
  entityId: string;
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  /**
   * Server revision this change was based on. `null` for an entity the server
   * has never seen (a creation); a number proves a sequential edit. Captured
   * when the outbox row is created, never recomputed at push time.
   */
  baseRevision: number | null;
  /**
   * Monotonic local outbox id. Lets the server recognise that a change
   * continues this device's own last accepted state even when the response to
   * the earlier push was lost.
   */
  clientSequence: number;
}

export interface PushResponse {
  revision: number;
  accepted: number;
  ignored: number;
  rejected: number;
  /**
   * The server revision assigned to each accepted change. Sent by sync-api
   * versions that support it; older servers omit the field, and the engine
   * then relies on the pull to heal local revisions.
   */
  acceptedChanges?: Array<{
    entityType: string;
    entityId: string;
    revision: number;
  }>;
  /**
   * Every non-conflicting change the server resolved, including idempotent
   * ignores. The engine records these before acking so an ambiguous retry
   * cannot leave local causality stale.
   */
  resolvedChanges?: Array<{
    entityType: string;
    entityId: string;
    revision: number;
    status: "accepted" | "ignored";
  }>;
  conflicts: Array<{
    id: string;
    entityType: string;
    entityId: string;
    winningUpdatedAt: string;
  }>;
  /**
   * Changes the server refused because the workspace lost access to the
   * project, or because a shared-project task used a label outside that
   * project. Newer servers always send the field; older servers omit it.
   */
  rejectedChanges?: Array<{
    entityType: string;
    entityId: string;
    code: "access_revoked" | "label_not_in_project";
  }>;
  /**
   * Person fields refused while the rest of a task change was accepted. The
   * authoritative task revision returned by the normal pull carries the
   * preserved assignee or owner.
   */
  assignmentRejections?: Array<{
    entityType: string;
    entityId: string;
    code: "assignee_not_active" | "owner_not_active";
  }>;
}

export interface PullResponse {
  workspaceRevision: number;
  nextRevision: number;
  hasMore: boolean;
  changes: Array<
    PushChange & {
      revision: number;
      sourceWorkspaceId: string | null;
    }
  >;
}

export interface RemoteConflictView {
  id: string;
  entityType: string;
  entityId: string;
  clientId: string | null;
  incomingUpdatedAt: string;
  winningUpdatedAt: string;
  incomingDeleted: boolean;
  winningDeleted: boolean;
  incomingData: Record<string, unknown>;
  winningData: Record<string, unknown>;
  revision: number;
  createdAt: string;
  resolvedAt: string | null;
  resolution: "cloud" | "local" | null;
}

export interface RemoteEntitySnapshot {
  entityType: string;
  entityId: string;
  deleted: boolean;
  data: Record<string, unknown>;
  updatedAt: string;
  revision: number;
}

export interface ConflictResponse {
  conflicts: RemoteConflictView[];
}

export interface ConflictDetailResponse {
  conflict: RemoteConflictView;
  current: RemoteEntitySnapshot | null;
}

interface ErrorBody {
  error?: string;
  code?: string;
  fieldErrors?: Record<string, string>;
}

export function rateLimitMessage(retryAfter: string | null, now = Date.now()): string {
  const header = retryAfter?.trim() ?? "";
  let seconds = Number.NaN;
  if (/^\d+$/.test(header)) {
    seconds = Number(header);
  } else if (header) {
    const at = Date.parse(header);
    if (!Number.isNaN(at)) seconds = (at - now) / 1_000;
  }
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "Too many attempts. Please wait a few minutes and try again.";
  }
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many attempts. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/** Seconds until the client may retry, parsed from a `retry-after` header. */
export function retryAfterSeconds(retryAfter: string | null, now = Date.now()): number | null {
  const header = retryAfter?.trim() ?? "";
  let seconds = Number.NaN;
  if (/^\d+$/.test(header)) {
    seconds = Number(header);
  } else if (header) {
    const at = Date.parse(header);
    if (!Number.isNaN(at)) seconds = (at - now) / 1_000;
  }
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.ceil(seconds);
}

export class PremiumApiClient {
  private readonly apiUrl: string;
  private token: string | null;

  constructor(apiUrl: string, token: string | null = null) {
    this.apiUrl = normalizeApiUrl(apiUrl);
    this.token = token;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  get baseUrl(): string {
    return this.apiUrl;
  }

  private async request<T>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      token?: string | null;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...options.headers,
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const token = options.token === undefined ? this.token : options.token;
    if (token) headers.Authorization = `Bearer ${token}`;

    let response: Response;
    try {
      response = await fetch(`${this.apiUrl}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      const message =
        error instanceof Error && error.name === "TimeoutError"
          ? "The sync server took too long to respond."
          : "Could not reach the sync server. Check your connection and API address.";
      throw new PremiumApiError(message, 0);
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const body = payload as ErrorBody | null;
      // Render/Cloudflare can send 429s with no JSON body, so don't rely on the
      // API's message here.
      if (response.status === 429) {
        const retryAfter = response.headers.get("retry-after");
        throw new PremiumApiError(
          rateLimitMessage(retryAfter),
          429,
          body?.code ?? "rate_limited",
          body?.fieldErrors ?? null,
          retryAfterSeconds(retryAfter),
        );
      }
      const firstFieldError = body?.fieldErrors ? Object.values(body.fieldErrors)[0] : undefined;
      throw new PremiumApiError(
        firstFieldError ?? body?.error ?? `The sync server returned ${response.status}.`,
        response.status,
        body?.code ?? null,
        body?.fieldErrors ?? null,
      );
    }

    return payload as T;
  }

  requestPasswordReset(email: string): Promise<{ message: string }> {
    return this.request("POST", "/v1/auth/password-reset/request", {
      body: { email },
      token: null,
    });
  }

  login(email: string, password: string): Promise<AuthResponse> {
    return this.request("POST", "/v1/auth/login", {
      body: { email, password },
      token: null,
    });
  }

  register(name: string, email: string, password: string): Promise<AuthResponse> {
    return this.request("POST", "/v1/auth/register", {
      body: { name, email, password },
      token: null,
    });
  }

  logout(): Promise<void> {
    return this.request("POST", "/v1/auth/logout", { token: this.token });
  }

  deleteAccount(confirmation: string): Promise<{ deleted: true }> {
    return this.request("DELETE", "/v1/auth/account", {
      body: { confirmation },
      token: this.token,
      timeoutMs: 30_000,
    });
  }

  me(): Promise<{ user: PremiumUser }> {
    return this.request("GET", "/v1/auth/me");
  }

  entitlement(): Promise<BillingStatusResponse> {
    return this.request("GET", "/v1/entitlement");
  }

  refreshBilling(): Promise<BillingStatusResponse> {
    return this.request("POST", "/v1/billing/refresh");
  }

  startCheckout(): Promise<{ url: string }> {
    return this.request("POST", "/v1/billing/checkout");
  }

  openPortal(): Promise<{ url: string }> {
    return this.request("POST", "/v1/billing/portal");
  }

  pullChanges(since: number, limit = 500): Promise<PullResponse> {
    return this.request(
      "GET",
      `/v1/sync/changes?since=${Math.max(0, Math.trunc(since))}&limit=${limit}`,
    );
  }

  /**
   * Replace the cloud workspace with a validated backup. The response carries
   * the revisions assigned to every restored entity (and the tombstones for
   * removed entities) so the local mirror can seed its revision table instead
   * of re-pushing the restored data.
   */
  restoreWorkspace(
    backup: unknown,
    idempotencyKey: string,
  ): Promise<{
    workspaceRevision: number;
    entities: Array<{ entityType: string; entityId: string; revision: number }>;
    snapshotId: string;
  }> {
    return this.request("POST", "/v1/sync/restore", {
      body: { backup },
      headers: { "Idempotency-Key": idempotencyKey },
      timeoutMs: 120_000,
    });
  }

  /** Download the pre-restore recovery snapshot retained by the server. */
  getRestoreSnapshot(snapshotId: string): Promise<{
    id: string;
    createdAt: string;
    backup: unknown;
  }> {
    return this.request("GET", `/v1/sync/restore-snapshots/${encodeURIComponent(snapshotId)}`, {
      timeoutMs: 120_000,
    });
  }

  pushChanges(
    changes: PushChange[],
    idempotencyKey: string,
    deviceId: string,
  ): Promise<PushResponse> {
    return this.request("POST", "/v1/sync/changes", {
      body: { changes },
      headers: {
        "Idempotency-Key": idempotencyKey,
        "X-Device-Id": deviceId,
      },
      timeoutMs: 30_000,
    });
  }

  conflicts(limit = 100): Promise<ConflictResponse> {
    return this.request("GET", `/v1/sync/conflicts?limit=${limit}`);
  }

  conflict(conflictId: string): Promise<ConflictDetailResponse> {
    return this.request("GET", `/v1/sync/conflicts/${encodeURIComponent(conflictId)}`);
  }

  resolveConflict(
    conflictId: string,
    resolution: "cloud" | "local",
  ): Promise<ConflictDetailResponse> {
    return this.request("POST", `/v1/sync/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
      body: { resolution },
    });
  }
}
