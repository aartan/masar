import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EntitlementCache } from "../desktop/src/premium/entitlement-cache";
import type { BillingStatusResponse } from "../desktop/src/premium/client";

function billing(entitled: boolean): BillingStatusResponse {
  return {
    entitlement: {
      entitled,
      reason: entitled ? "active" : "canceled",
      status: entitled ? "active" : "canceled",
      currentPeriodEnd: null,
      trialEnd: null,
      cancelAtPeriodEnd: false,
    },
    subscription: null,
    billingConfigured: true,
  };
}

describe("EntitlementCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches once while the value is fresh", async () => {
    const fetch = vi.fn().mockResolvedValue(billing(true));
    const cache = new EntitlementCache(fetch);

    await cache.get();
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refetches after the TTL expires", async () => {
    const fetch = vi.fn().mockResolvedValue(billing(true));
    const cache = new EntitlementCache(fetch);

    await cache.get();
    vi.advanceTimersByTime(60_001);
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refetches immediately after invalidation (session change)", async () => {
    const fetch = vi.fn().mockResolvedValue(billing(true));
    const cache = new EntitlementCache(fetch);

    await cache.get();
    cache.invalidate();
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
