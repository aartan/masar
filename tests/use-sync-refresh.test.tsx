// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SyncStatus } from "@/lib/premium-types";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

/**
 * A workspace switch reloads the window mid-cycle, so a sync can be running
 * before this page existed and its `syncing` broadcast is lost with the old
 * document. The hook must seed its previous phase from the getSyncStatus
 * snapshot so the following `idle` still counts as a completion.
 */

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
    getSyncStatus: vi.fn(async () => statusFor({ phase: "syncing", initialSync: true })),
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

describe("useOnSyncComplete", () => {
  it("fires when a sync that began before mount completes", async () => {
    const callback = vi.fn();
    renderHook(() => useOnSyncComplete(callback));
    await act(async () => {
      // Let the getSyncStatus snapshot resolve; the lost `syncing` broadcast
      // never reaches this page.
    });

    emit(statusFor({ phase: "idle", initialSync: false }));

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("fires only once per observed completion", async () => {
    const callback = vi.fn();
    renderHook(() => useOnSyncComplete(callback));
    await act(async () => {});

    emit(statusFor({ phase: "idle", initialSync: false }));
    emit(statusFor({ phase: "idle", initialSync: false }));
    emit(statusFor({ phase: "syncing", initialSync: false }));
    emit(statusFor({ phase: "idle", initialSync: false }));

    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("does not fire when no sync has been running", async () => {
    bridge.getSyncStatus = vi.fn(async () => statusFor({ phase: "idle", initialSync: false }));
    const callback = vi.fn();
    renderHook(() => useOnSyncComplete(callback));
    await act(async () => {});

    emit(statusFor({ phase: "idle", initialSync: false }));

    expect(callback).not.toHaveBeenCalled();
  });
});
