import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveWithRetry } from "@/lib/resolve-with-retry";

/**
 * Notification targets resolve against the local mirror, which may lag the
 * realtime notification broadcast by one sync cycle. Resolution retries
 * briefly (bounded, client-side only — no network timeout changes) and then
 * lets the navigation fallback ladder take over.
 */
describe("resolveWithRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns immediately when the first attempt resolves", async () => {
    const resolve = vi.fn().mockResolvedValue("found");
    await expect(resolveWithRetry(resolve, { attempts: 4, delayMs: 100 })).resolves.toBe("found");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("retries until a later attempt resolves", async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("found");
    const promise = resolveWithRetry(resolve, { attempts: 4, delayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe("found");
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it("treats thrown resolution errors as not-found and retries", async () => {
    const resolve = vi.fn().mockRejectedValueOnce(new Error("404")).mockResolvedValueOnce("found");
    const promise = resolveWithRetry(resolve, { attempts: 4, delayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe("found");
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("returns null after exhausting the attempts", async () => {
    const resolve = vi.fn().mockResolvedValue(null);
    const promise = resolveWithRetry(resolve, { attempts: 3, delayMs: 100 });
    await vi.advanceTimersByTimeAsync(300);
    await expect(promise).resolves.toBeNull();
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it("does not sleep before the first attempt", async () => {
    const resolve = vi.fn().mockResolvedValue(null);
    const promise = resolveWithRetry(resolve, { attempts: 2, delayMs: 100 });
    // No timer advanced: the first attempt must already be in flight.
    expect(resolve).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBeNull();
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});
