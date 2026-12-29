// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SyncStatus } from "@/lib/premium-types";
import { useRevokedAccess } from "@/lib/use-revoked-access";

function statusFor(patch: Partial<SyncStatus>): SyncStatus {
  return {
    phase: "idle",
    lastSyncedAt: null,
    pendingChanges: 0,
    lastError: null,
    lastConflictCount: 0,
    skippedChanges: 0,
    rejectedChanges: 0,
    initialSync: false,
    revokedProjectIds: [],
    ...patch,
  };
}

let listeners: Array<(status: SyncStatus) => void>;
let bridge: {
  getSyncStatus: ReturnType<typeof vi.fn>;
  onSyncStatus: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  listeners = [];
  bridge = {
    getSyncStatus: vi.fn(async () => statusFor({})),
    onSyncStatus: vi.fn((listener: (status: SyncStatus) => void) => {
      listeners.push(listener);
      return () => {
        listeners = listeners.filter((entry) => entry !== listener);
      };
    }),
  };
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = bridge;
});

afterEach(() => {
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
});

function emit(status: SyncStatus) {
  act(() => {
    for (const listener of [...listeners]) listener(status);
  });
}

describe("useRevokedAccess", () => {
  it("is false while no revocation has been reported", async () => {
    const { result } = renderHook(() => useRevokedAccess("project-1"));
    await act(async () => {});
    expect(result.current).toBe(false);
  });

  it("turns true when the latest sync revokes the project", async () => {
    const { result } = renderHook(() => useRevokedAccess("project-1"));
    await act(async () => {});
    emit(statusFor({ revokedProjectIds: ["project-1"] }));
    expect(result.current).toBe(true);
  });

  it("ignores revocations of other projects", async () => {
    const { result } = renderHook(() => useRevokedAccess("project-1"));
    await act(async () => {});
    emit(statusFor({ revokedProjectIds: ["project-2"] }));
    expect(result.current).toBe(false);
  });

  it("stays false when the project id is not known", async () => {
    const { result } = renderHook(() => useRevokedAccess(undefined));
    await act(async () => {});
    emit(statusFor({ revokedProjectIds: ["project-1"] }));
    expect(result.current).toBe(false);
  });
});
