// @vitest-environment jsdom
import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InitialSyncGate } from "@/components/layout/initial-sync-gate";
import type { SyncStatus } from "@/lib/premium-types";

/**
 * The gate renders only while the main process reports an unresolved initial
 * sync. Tests drive it through a mock of the preload bridge, mirroring how
 * `useSyncStatus` consumes `window.masarDesktop`.
 */

interface BridgeMock {
  getSyncStatus: ReturnType<typeof vi.fn>;
  onSyncStatus: ReturnType<typeof vi.fn>;
  syncNow: ReturnType<typeof vi.fn>;
  dismissInitialSync: ReturnType<typeof vi.fn>;
}

let bridge: BridgeMock;
let statusListeners: Array<(status: SyncStatus) => void>;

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

function emit(status: SyncStatus) {
  act(() => {
    for (const listener of statusListeners) listener(status);
  });
}

beforeEach(() => {
  statusListeners = [];
  bridge = {
    getSyncStatus: vi.fn(async () => statusFor({})),
    onSyncStatus: vi.fn((listener: (status: SyncStatus) => void) => {
      statusListeners.push(listener);
      return () => {
        statusListeners = statusListeners.filter((entry) => entry !== listener);
      };
    }),
    syncNow: vi.fn(async () => statusFor({ phase: "syncing" })),
    // Mirrors the main process: clearing the flag broadcasts it, so the gate
    // disappears via the status subscription rather than local state.
    dismissInitialSync: vi.fn(async () => {
      for (const listener of [...statusListeners]) {
        listener(statusFor({ phase: "idle", initialSync: false }));
      }
      return undefined;
    }),
  };
  (window as unknown as { masarDesktop?: unknown }).masarDesktop = bridge;
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as { masarDesktop?: unknown }).masarDesktop;
});

describe("InitialSyncGate", () => {
  it("renders nothing when there is no initial sync", () => {
    render(<InitialSyncGate />);
    expect(document.body.textContent).toBe("");
  });

  it("renders nothing for disconnected and subscription_required phases", () => {
    const { rerender } = render(<InitialSyncGate />);
    for (const phase of ["disconnected", "subscription_required"] as const) {
      emit(statusFor({ phase, initialSync: true }));
      rerender(<InitialSyncGate />);
      expect(document.body.textContent).toBe("");
    }
  });

  it("keeps the gate up across an intermediate idle while the download is still pending", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "idle", initialSync: true }));

    expect(screen.getByText("Syncing your workspace…")).toBeTruthy();
  });

  it("shows the syncing state while the initial sync is running", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "syncing", initialSync: true }));

    expect(screen.getByText("Syncing your workspace…")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("hides the escape hatch until the sync has run for a while", () => {
    vi.useFakeTimers();
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "syncing", initialSync: true }));

    expect(screen.queryByText("Start using Masar now")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText("Start using Masar now")).toBeTruthy();
  });

  it("shows the error state with the engine's message", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "error", initialSync: true, lastError: "You are offline." }));

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("You are offline.")).toBeTruthy();
    expect(screen.getByText("Retry")).toBeTruthy();
    expect(screen.getByText("Continue anyway")).toBeTruthy();
  });

  it("dismissing the syncing state calls dismissInitialSync and hides the gate", () => {
    vi.useFakeTimers();
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "syncing", initialSync: true }));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => {
      screen.getByText("Start using Masar now").click();
    });

    expect(bridge.dismissInitialSync).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toBe("");
  });

  it("continuing anyway from the error state calls dismissInitialSync", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "error", initialSync: true, lastError: "Boom" }));
    act(() => {
      screen.getByText("Continue anyway").click();
    });

    expect(bridge.dismissInitialSync).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toBe("");
  });

  it("retrying from the error state triggers a sync cycle", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "error", initialSync: true, lastError: "Boom" }));
    act(() => {
      screen.getByText("Retry").click();
    });

    expect(bridge.syncNow).toHaveBeenCalledTimes(1);
  });

  it("unmounts when the engine reports the sync completed", () => {
    render(<InitialSyncGate />);
    emit(statusFor({ phase: "syncing", initialSync: true }));
    expect(screen.getByText("Syncing your workspace…")).toBeTruthy();

    emit(statusFor({ phase: "idle", initialSync: false }));
    expect(document.body.textContent).toBe("");
  });
});
