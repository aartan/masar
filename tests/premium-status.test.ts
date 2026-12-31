import { describe, expect, it } from "vitest";

import { loadStatusView } from "../desktop/src/premium/status";
import type { BillingStatusResponse } from "../desktop/src/premium/client";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const BILLING: BillingStatusResponse = {
  entitlement: {
    entitled: false,
    reason: "none",
    status: null,
    currentPeriodEnd: null,
    trialEnd: null,
    cancelAtPeriodEnd: false,
  },
  subscription: null,
  billingConfigured: false,
};

describe("loadStatusView", () => {
  it("starts both loaders before either settles", async () => {
    const billing = deferred<BillingStatusResponse>();
    const calls: string[] = [];

    const result = loadStatusView(
      () => {
        calls.push("billing");
        return billing.promise;
      },
      () => {
        calls.push("profile");
        return Promise.resolve();
      },
    );

    // Both fetches are in flight before any awaits the other.
    expect(calls).toEqual(["billing", "profile"]);

    billing.resolve(BILLING);
    await expect(result).resolves.toEqual(BILLING);
  });

  it("waits for the profile loader before resolving", async () => {
    const profile = deferred<void>();
    let settled = false;

    const result = loadStatusView(
      () => Promise.resolve(BILLING),
      () => profile.promise,
    ).then((value) => {
      settled = true;
      return value;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    profile.resolve();
    await expect(result).resolves.toEqual(BILLING);
  });

  it("propagates a billing failure", async () => {
    await expect(
      loadStatusView(
        () => Promise.reject(new Error("entitlement down")),
        () => Promise.resolve(),
      ),
    ).rejects.toThrow("entitlement down");
  });

  it("propagates a profile failure", async () => {
    await expect(
      loadStatusView(
        () => Promise.resolve(BILLING),
        () => Promise.reject(new Error("profile refresh failed")),
      ),
    ).rejects.toThrow("profile refresh failed");
  });
});
