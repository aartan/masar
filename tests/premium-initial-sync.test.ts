import { describe, expect, it } from "vitest";

import { probeRemoteData } from "../desktop/src/premium/initial-sync";
import { PremiumApiError } from "../desktop/src/premium/client";

/**
 * The pre-flight probe decides whether the sign-in flow should gate the app on
 * an initial sync. It is one cheap paged pull; `workspaceRevision` is the
 * server's current revision, so 0 means the account has never synced anything.
 */
function probeClient(overrides: {
  revision?: number;
  error?: PremiumApiError | Error;
}): Parameters<typeof probeRemoteData>[0] {
  return {
    pullChanges: async () => {
      if (overrides.error) throw overrides.error;
      return {
        workspaceRevision: overrides.revision ?? 0,
        nextRevision: 0,
        hasMore: false,
        changes: [],
      };
    },
  } as unknown as Parameters<typeof probeRemoteData>[0];
}

describe("probeRemoteData", () => {
  it("returns false when the account has never synced anything", async () => {
    const result = await probeRemoteData(probeClient({ revision: 0 }));

    expect(result).toBe(false);
  });

  it("returns true when the server reports a nonzero revision", async () => {
    const result = await probeRemoteData(probeClient({ revision: 42 }));

    expect(result).toBe(true);
  });

  it("returns false on 402 — the account cannot sync, so nothing will download", async () => {
    const result = await probeRemoteData(
      probeClient({ error: new PremiumApiError("Subscription required", 402) }),
    );

    expect(result).toBe(false);
  });

  it("returns true on other API failures — data may exist, so the gate must not be skipped", async () => {
    const result = await probeRemoteData(
      probeClient({ error: new PremiumApiError("Server error", 500) }),
    );

    expect(result).toBe(true);
  });

  it("returns true on network failures — inconclusive probes must not flash an empty app", async () => {
    const result = await probeRemoteData(
      probeClient({ error: new PremiumApiError("Could not reach the sync server", 0) }),
    );

    expect(result).toBe(true);
  });
});
