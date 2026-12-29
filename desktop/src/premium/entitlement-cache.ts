import type { BillingStatusResponse } from "./client";

const ENTITLEMENT_TTL_MS = 60_000;

/**
 * Short-TTL cache for the premium entitlement endpoint, shared by the sync
 * engine (one fetch per cycle) and the renderer's premium-status fetches.
 * The server still enforces entitlement on every push, so a cached read can
 * never allow unauthorized writes — it only collapses redundant requests
 * within a minute of each other.
 */
export class EntitlementCache {
  private cached: { at: number; value: BillingStatusResponse } | null = null;

  constructor(private readonly fetch: () => Promise<BillingStatusResponse>) {}

  async get(): Promise<BillingStatusResponse> {
    if (this.cached && Date.now() - this.cached.at < ENTITLEMENT_TTL_MS) {
      return this.cached.value;
    }
    const value = await this.fetch();
    this.cached = { at: Date.now(), value };
    return value;
  }

  invalidate(): void {
    this.cached = null;
  }
}
