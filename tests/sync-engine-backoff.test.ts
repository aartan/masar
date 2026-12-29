import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PremiumApiError,
  type BillingStatusResponse,
  type PremiumApiClient,
} from "../desktop/src/premium/client";
import { SyncEngine } from "../desktop/src/premium/sync-engine";
import type { SyncStatus } from "../src/lib/premium-types";

function rateLimitedClient(onMe: () => void): PremiumApiClient {
  return {
    me: async () => {
      onMe();
      throw new PremiumApiError("Too many attempts.", 429, "rate_limited", null, 120);
    },
  } as unknown as PremiumApiClient;
}

function makeEngine(getClient: () => PremiumApiClient | null, statuses: SyncStatus[] = []) {
  return new SyncEngine({
    getClient,
    getEntitlement: async (): Promise<BillingStatusResponse> => ({
      entitlement: {
        entitled: true,
        reason: "active",
        status: "active",
        currentPeriodEnd: null,
        trialEnd: null,
        cancelAtPeriodEnd: false,
      },
      subscription: null,
      billingConfigured: true,
    }),
    getLocalOrigin: () => "http://localhost",
    isOnline: () => true,
    log: () => {},
    onStatus: (status) => statuses.push(status),
    onUnauthorized: () => {},
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SyncEngine retry-after backoff lifecycle", () => {
  it("N5: a rate-limited account's backoff does not leak into the next account", async () => {
    let meCalls = 0;
    const client = rateLimitedClient(() => {
      meCalls += 1;
    });
    const engine = makeEngine(() => client);

    // First cycle hits the 429 and arms the backoff.
    await engine.syncNow("test");
    expect(meCalls).toBe(1);

    // Within the backoff window further cycles do not call the API.
    await engine.syncNow("test");
    expect(meCalls).toBe(1);

    // Sign-out clears account-scoped retry state.
    engine.disconnect();

    // The same session re-attempting (or a different account signing in)
    // starts immediately instead of waiting out the old deadline.
    await engine.syncNow("test");
    expect(meCalls).toBe(2);

    engine.stop();
  });

  it("N5: the backoff still applies within one account session", async () => {
    let meCalls = 0;
    const client = rateLimitedClient(() => {
      meCalls += 1;
    });
    const engine = makeEngine(() => client);

    await engine.syncNow("test");
    expect(meCalls).toBe(1);
    await engine.syncNow("test");
    expect(meCalls).toBe(1); // still backed off — no disconnect happened
    engine.stop();
  });
});
