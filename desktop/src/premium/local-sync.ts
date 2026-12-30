import type {
  AcceptedSyncChange,
  ApplyResult,
  LocalSyncChange,
  RemoteConflict,
  RemoteSyncChange,
  SyncStateView,
} from "../../../src/sync/contract";

/**
 * Typed client for the local loopback sync API (`/api/sync/*`) consumed by
 * the Electron main process's sync engine. The contract types live in
 * `src/sync/contract.ts`; this module is Electron-main-specific and never
 * enters the renderer graph. Both halves ship together, so the client trusts
 * the contract — zod validation on the route side remains the runtime guard.
 */
export class LocalSyncClient {
  constructor(private readonly origin: string) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.origin}${path}`, {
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

  /** Bind the mirror to the premium account and prepare the outbox state. */
  async prepareSyncState(remoteUserId: string, resetCursor = false): Promise<SyncStateView> {
    const response = await this.request<{ state: SyncStateView }>("POST", "/api/sync/prepare", {
      remoteUserId,
      resetCursor,
    });
    return response.state;
  }

  /** The current local sync state (pending count, conflict count, cursor). */
  async syncState(): Promise<SyncStateView> {
    const response = await this.request<{ state: SyncStateView }>("GET", "/api/sync/state");
    return response.state;
  }

  /** Outbox rows after `afterId`, ordered by id. */
  async pendingChanges(afterId: number, limit: number): Promise<LocalSyncChange[]> {
    const response = await this.request<{ changes: LocalSyncChange[] }>(
      "GET",
      `/api/sync/pending?after=${afterId}&limit=${limit}`,
    );
    return response.changes;
  }

  /** Apply one pulled page; returns applied/skipped counts and revocations. */
  async applyChanges(nextRevision: number, changes: RemoteSyncChange[]): Promise<ApplyResult> {
    return this.request<ApplyResult>("POST", "/api/sync/apply", { nextRevision, changes });
  }

  /** Acknowledge pushed outbox rows and record the server's revisions. */
  async acknowledge(throughId: number, accepted: AcceptedSyncChange[] = []): Promise<number> {
    const response = await this.request<{ deleted: number }>("POST", "/api/sync/ack", {
      throughId,
      accepted,
    });
    return response.deleted;
  }

  /** Persist the server's conflict snapshots locally. */
  async recordConflicts(conflicts: RemoteConflict[]): Promise<number> {
    const response = await this.request<{ recorded: number }>(
      "POST",
      "/api/sync/conflicts/record",
      { conflicts },
    );
    return response.recorded;
  }
}
