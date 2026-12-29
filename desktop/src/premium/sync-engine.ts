import { createHash } from "node:crypto";

import type { SyncStatus } from "../../../src/lib/premium-types";
import type { LocalSyncChange, SyncStateView } from "../../../src/sync/local";
import {
  PremiumApiError,
  type BillingStatusResponse,
  type PremiumApiClient,
  type PushChange,
  type RemoteConflictView,
} from "./client";

interface LocalApplyResponse {
  applied: number;
  skipped: Array<{ entityType: string; entityId: string; reason: string }>;
  lastRevision: number;
  revokedProjectIds?: string[];
}

interface SyncEngineOptions {
  getClient(): PremiumApiClient | null;
  /** Entitlement check, typically a short-TTL cache shared with the UI. */
  getEntitlement(): Promise<BillingStatusResponse>;
  getLocalOrigin(): string;
  isOnline(): boolean;
  log(line: string): void;
  onStatus(status: SyncStatus): void;
  /** Called with the client whose request was rejected with 401. */
  onUnauthorized(client: PremiumApiClient): void;
}

const INITIAL_STATUS: SyncStatus = {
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

export class SyncEngine {
  private status: SyncStatus = { ...INITIAL_STATUS };
  private inFlight: Promise<SyncStatus> | null = null;
  private interval: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private rerunTimer: NodeJS.Timeout | null = null;
  private rerunRequested = false;
  /** Earliest wall-clock time the next cycle may start (honors `retry-after`). */
  private nextAllowedAt = 0;

  constructor(private readonly options: SyncEngineOptions) {}

  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      if (this.options.getClient()) void this.syncNow("interval");
    }, 60_000);
    this.interval.unref?.();
    if (this.options.getClient()) {
      setTimeout(() => void this.syncNow("startup"), 1_500).unref?.();
    }
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    if (this.debounce) clearTimeout(this.debounce);
    if (this.rerunTimer) clearTimeout(this.rerunTimer);
    this.interval = null;
    this.debounce = null;
    this.rerunTimer = null;
    this.rerunRequested = false;
  }

  disconnect(): void {
    // Account-scoped state must not survive sign-out: a newly authenticated
    // account's first sync cycle must not inherit the previous account's
    // rate-limit backoff deadline or a pending deferred rerun.
    this.nextAllowedAt = 0;
    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer);
      this.rerunTimer = null;
    }
    this.rerunRequested = false;
    this.update({ ...INITIAL_STATUS });
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  /**
   * Mark that the first sync of a freshly signed-in account is pending, so the
   * renderer can gate the UI until the workspace has been downloaded. Called by
   * the sign-in flow after `adoptSession` (whose `disconnect()` resets status).
   */
  setInitialSync(pending: boolean): void {
    this.update({ initialSync: pending });
  }

  /**
   * Let the user leave the initial-sync gate without stopping the in-flight
   * cycle. Clearing the flag in main-process state means the gate cannot
   * reappear, including after a window reload; the cycle still completes and
   * the renderer refreshes on the usual `syncing → idle` transition. When the
   * engine is sitting in the between-cycle lull (phase held at `syncing` while
   * the download is incomplete), settle it so the sidebar does not keep
   * spinning after the gate is gone.
   */
  dismissInitialSync(): void {
    const patch: Partial<SyncStatus> = { initialSync: false };
    if (!this.inFlight && this.status.phase === "syncing") {
      patch.phase = "idle";
    }
    this.update(patch);
  }

  notifyDataChanged(): void {
    if (!this.options.getClient()) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.syncNow("local-change");
    }, 1_500);
    this.debounce.unref?.();
  }

  syncNow(reason = "manual"): Promise<SyncStatus> {
    // While account deletion or a workspace restore pauses sync there is no
    // client. Do not start a cycle or reset the last meaningful status.
    if (!this.options.getClient()) return Promise.resolve(this.status);
    // Honor the server's backoff: a rate-limited client waits until the
    // advertised time instead of re-hitting the API every minute.
    const waitMs = this.nextAllowedAt - Date.now();
    if (waitMs > 0) {
      this.scheduleBackoffRerun(waitMs);
      return Promise.resolve(this.status);
    }
    if (this.inFlight) {
      // Do not lose a local-change notification that arrives during a long
      // request. Run one more cycle as soon as this one drains.
      this.rerunRequested = true;
      return this.inFlight;
    }
    this.inFlight = this.run(reason).finally(() => {
      this.inFlight = null;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        this.rerunTimer = setTimeout(() => {
          this.rerunTimer = null;
          if (this.options.getClient()) void this.syncNow("queued");
        }, 0);
        this.rerunTimer.unref?.();
      }
    });
    return this.inFlight;
  }

  /** Schedule one deferred cycle after the server's requested delay. */
  private scheduleBackoffRerun(waitMs: number): void {
    if (this.rerunTimer) clearTimeout(this.rerunTimer);
    this.rerunTimer = setTimeout(() => {
      this.rerunTimer = null;
      if (this.options.getClient() && Date.now() >= this.nextAllowedAt) {
        void this.syncNow("retry-after");
      }
    }, waitMs + 500);
    this.rerunTimer.unref?.();
  }

  idle(): Promise<void> {
    if (!this.inFlight) return Promise.resolve();
    return this.inFlight.then(() => undefined);
  }

  private update(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch };
    this.options.onStatus(this.status);
  }

  private async run(reason: string, isRetry = false): Promise<SyncStatus> {
    const client = this.options.getClient();
    if (!client) {
      this.update({ ...INITIAL_STATUS });
      return this.status;
    }
    if (!this.options.isOnline()) {
      this.update({
        phase: "error",
        lastError: "You are offline. Local changes are saved and will sync later.",
      });
      return this.status;
    }

    this.options.log(`[sync] starting (${reason})`);
    this.update({ phase: "syncing", lastError: null, skippedChanges: 0, rejectedChanges: 0 });

    try {
      const me = await client.me();
      const billing = await this.options.getEntitlement();
      const localState = await this.prepare(me.user.id);

      if (!billing.entitlement.entitled) {
        this.update({
          phase: "subscription_required",
          pendingChanges: localState.pendingChanges,
          lastError: null,
          initialSync: false,
        });
        return this.status;
      }

      const firstPush = await this.pushAll(client, localState.deviceId);
      const pull = await this.pullAll(client, me.user.id, localState.lastRevision);
      // Conflicts are now surfaced to the user and must not be retried
      // automatically. A pull can still skip a locally newer row, which is a
      // normal local-wins reconciliation and should be pushed again.
      const secondPush =
        pull.skipped > 0
          ? await this.pushAll(client, localState.deviceId)
          : { conflicts: 0, pushed: 0, rejected: 0 };
      const state = await this.localRequest<{ state: SyncStateView }>("GET", "/api/sync/state");

      // The initial sync of a freshly signed-in account must not report idle
      // until the download actually reached the server's tip. A cycle can be
      // cut off by the page cap or restarted by a cursor reset, leaving data
      // still pending for the next cycle; the gate stays up across them.
      const initialSyncPending = this.status.initialSync && !pull.completed;

      this.update({
        phase: initialSyncPending ? "syncing" : "idle",
        pendingChanges: state.state.pendingChanges,
        lastSyncedAt: state.state.lastSyncedAt ?? new Date().toISOString(),
        lastConflictCount: state.state.conflictCount,
        skippedChanges: pull.skipped,
        rejectedChanges: firstPush.rejected + secondPush.rejected,
        lastError: null,
        initialSync: initialSyncPending,
        revokedProjectIds: pull.revokedProjectIds,
      });
      this.options.log(
        initialSyncPending
          ? `[sync] initial download incomplete (${pull.applied} applied so far); continuing next cycle`
          : `[sync] completed: pushed=${firstPush.pushed + secondPush.pushed} pulled=${pull.applied} conflicts=${state.state.conflictCount} skipped=${pull.skipped}`,
      );
      return this.status;
    } catch (error) {
      if (error instanceof PremiumApiError) {
        if (error.status === 401) {
          this.options.onUnauthorized(client);
          this.update({
            ...INITIAL_STATUS,
            phase: "error",
            lastError: "Your premium session expired. Sign in again.",
          });
          return this.status;
        }
        if (error.status === 402) {
          const pending = await this.safePendingCount();
          this.update({
            phase: "subscription_required",
            pendingChanges: pending,
            lastError: null,
            initialSync: false,
          });
          return this.status;
        }
        // Expected intermediate states: the server is mid-replication, a
        // previous request with the same idempotency key is still in flight,
        // or the workspace locks are contended. These are progress, never
        // failures — surfacing them as "Sync needs attention" would mislead
        // the user about a healthy sync.
        if (
          error.code === "replication_in_progress" ||
          error.code === "request_in_progress" ||
          error.code === "sync_in_progress"
        ) {
          this.update({ phase: "syncing", lastError: null });
          this.options.log(`[sync] transient (${error.code}); retrying next cycle`);
          return this.status;
        }
        // The server asked for a delay: wait until the advertised time instead
        // of hammering the API at the fixed interval.
        if (error.retryAfterSeconds != null && error.retryAfterSeconds > 0) {
          this.nextAllowedAt = Date.now() + error.retryAfterSeconds * 1_000;
          this.scheduleBackoffRerun(error.retryAfterSeconds * 1_000);
          this.update({ phase: "error", lastError: error.message });
          this.options.log(`[sync] rate limited; retrying in ${error.retryAfterSeconds}s`);
          return this.status;
        }
        // A network timeout can simply mean the server is busy (the first
        // pull after acceptance runs the initial replication). Retry once
        // immediately before declaring an error.
        if (error.status === 0 && !isRetry) {
          this.options.log("[sync] request timed out; retrying once");
          return this.run(reason, true);
        }
        this.update({ phase: "error", lastError: error.message });
        this.options.log(`[sync] failed: ${error.message}`);
        return this.status;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.update({ phase: "error", lastError: message });
      this.options.log(`[sync] failed: ${message}`);
      return this.status;
    }
  }

  private async prepare(remoteUserId: string): Promise<SyncStateView> {
    const response = await this.localRequest<{ state: SyncStateView }>(
      "POST",
      "/api/sync/prepare",
      { remoteUserId },
    );
    return response.state;
  }

  private async pushAll(
    client: PremiumApiClient,
    deviceId: string,
  ): Promise<{ pushed: number; conflicts: number; rejected: number }> {
    let pushed = 0;
    let conflicts = 0;
    let rejected = 0;
    let lastId = 0;

    for (let batch = 0; batch < 50; batch += 1) {
      const data = await this.localRequest<{ changes: LocalSyncChange[] }>(
        "GET",
        `/api/sync/pending?after=${lastId}&limit=200`,
      );
      if (data.changes.length === 0) break;

      const first = data.changes[0]!;
      const last = data.changes[data.changes.length - 1]!;

      // A sync can overlap local edits. Two snapshots of the same entity that
      // were queued during the previous request must not be pushed together:
      // only the newest snapshot is meaningful, and sending both makes the
      // second one look concurrent to the server.
      const newestByEntity = new Map<string, LocalSyncChange>();
      for (const change of data.changes) {
        const key = `${change.entityType}\u0000${change.entityId}`;
        const current = newestByEntity.get(key);
        if (!current || change.id > current.id) newestByEntity.set(key, change);
      }
      const changesToPush = [...newestByEntity.values()].sort((a, b) => a.id - b.id);

      const pushChanges = changesToPush.map<PushChange>((change) => ({
        entityType: change.entityType,
        entityId: change.entityId,
        deleted: change.deleted,
        data: change.data,
        updatedAt: change.updatedAt,
        baseRevision: change.baseRevision,
        clientSequence: change.id,
      }));
      // Retrying the exact same request must reuse the key; retrying the same
      // outbox row after a conflict resolution is a different request and must
      // not collide with the previous response.
      const bodyHash = createHash("sha256")
        .update(JSON.stringify(pushChanges))
        .digest("hex")
        .slice(0, 20);
      const response = await client.pushChanges(
        pushChanges,
        `${deviceId}:${first.id}:${last.id}:${bodyHash}`,
        deviceId,
      );

      pushed += response.accepted;
      conflicts += response.conflicts.length;
      if (response.rejectedChanges && response.rejectedChanges.length > 0) {
        // The server refused these because the workspace lost access to the
        // project (revoked membership or role). The ack below drops the
        // outbox rows; the local entity data survives and the project-removal
        // export preserves it if tombstones follow. Never retry them.
        rejected += response.rejectedChanges.length;
        this.options.log(
          `[sync] ${response.rejectedChanges.length} change(s) rejected: access revoked`,
        );
        for (const rejectedChange of response.rejectedChanges) {
          this.options.log(
            `[sync] rejected ${rejectedChange.entityType} ${rejectedChange.entityId} (${rejectedChange.code})`,
          );
        }
      }

      if (response.conflicts.length > 0) {
        // Fetch and record conflict snapshots in bounded chunks. A board
        // reorder can produce up to a full batch of conflicts, and sending
        // hundreds in one request would exceed the local route limit.
        const conflicts: RemoteConflictView[] = [];
        for (let offset = 0; offset < response.conflicts.length; offset += 20) {
          const chunk = response.conflicts.slice(offset, offset + 20);
          const details = await Promise.all(chunk.map((conflict) => client.conflict(conflict.id)));
          conflicts.push(...details.map((detail) => detail.conflict));
        }
        for (let offset = 0; offset < conflicts.length; offset += 50) {
          await this.localRequest("POST", "/api/sync/conflicts/record", {
            conflicts: conflicts.slice(offset, offset + 50),
          });
        }
      }

      // Conflict rows are safe in sync_conflicts now; the outbox rows can be
      // removed rather than retried. Pull will skip these entities until the
      // user resolves them. Record both accepted and ignored revisions in the
      // same local transaction so an edit made before the next pull already
      // carries the correct base revision.
      await this.localRequest("POST", "/api/sync/ack", {
        throughId: last.id,
        accepted: response.resolvedChanges ?? response.acceptedChanges ?? [],
      });
      lastId = last.id;
    }

    return { pushed, conflicts, rejected };
  }

  private async pullAll(
    client: PremiumApiClient,
    remoteUserId: string,
    initialRevision: number,
  ): Promise<{
    applied: number;
    skipped: number;
    completed: boolean;
    revokedProjectIds: string[];
  }> {
    let cursor = initialRevision;
    let applied = 0;
    let skipped = 0;
    let completed = false;
    const revokedProjectIds = new Set<string>();

    for (let page = 0; page < 100; page += 1) {
      let response = await client.pullChanges(cursor);
      if (response.workspaceRevision < cursor) {
        this.options.log("[sync] remote revision moved backwards; restarting cursor");
        await this.localRequest("POST", "/api/sync/prepare", {
          remoteUserId,
          resetCursor: true,
        });
        cursor = 0;
        response = await client.pullChanges(0);
      }

      if (response.changes.length > 0) {
        const appliedResult = await this.localRequest<LocalApplyResponse>(
          "POST",
          "/api/sync/apply",
          {
            nextRevision: response.nextRevision,
            changes: response.changes,
          },
        );
        applied += appliedResult.applied;
        skipped += appliedResult.skipped.length;
        for (const projectId of appliedResult.revokedProjectIds ?? []) {
          revokedProjectIds.add(projectId);
        }
      } else {
        await this.localRequest("POST", "/api/sync/apply", {
          nextRevision: response.nextRevision,
          changes: [],
        });
      }

      cursor = response.nextRevision;
      completed = !response.hasMore;
      if (completed) break;
    }

    return { applied, skipped, completed, revokedProjectIds: [...revokedProjectIds] };
  }

  private async localRequest<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const origin = this.options.getLocalOrigin();
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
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
          : `Local sync request failed (${response.status}).`;
      throw new Error(message);
    }
    return payload as T;
  }

  private async safePendingCount(): Promise<number> {
    try {
      const state = await this.localRequest<{ state: SyncStateView }>("GET", "/api/sync/state");
      return state.state.pendingChanges;
    } catch {
      return this.status.pendingChanges;
    }
  }
}
