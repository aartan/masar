import { afterEach, describe, expect, it, vi } from "vitest";

type CoalesceModule = typeof import("@/lib/coalesce-latest");

/** Fresh module instance per test: the registry is module-level state. */
async function freshCoalesce(): Promise<CoalesceModule> {
  vi.resetModules();
  return await import("@/lib/coalesce-latest");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("coalesceLatest", () => {
  it("dedupes concurrent calls with the same key into one execution plus one trailing rerun", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const fn = vi.fn(async () => "value");

    const first = coalesceLatest("k", fn);
    const second = coalesceLatest("k", fn);
    expect(fn).toHaveBeenCalledTimes(1);

    await expect(first).resolves.toBe("value");
    await expect(second).resolves.toBe("value");
    // The mid-flight trigger scheduled exactly one trailing rerun — never a
    // parallel duplicate of the in-flight execution.
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("runs different keys independently", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const fnA = vi.fn(async () => "a");
    const fnB = vi.fn(async () => "b");

    await Promise.all([coalesceLatest("ka", fnA), coalesceLatest("kb", fnB)]);
    expect(fnA).toHaveBeenCalledTimes(1);
    expect(fnB).toHaveBeenCalledTimes(1);
  });

  it("schedules exactly one trailing rerun for mid-flight triggers", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const firstAttempt = deferred<string>();
    let calls = 0;
    const fn = vi.fn(() => {
      calls += 1;
      return calls === 1 ? firstAttempt.promise : Promise.resolve("second");
    });

    const first = coalesceLatest("k", fn);
    const triggerA = coalesceLatest("k", fn);
    const triggerB = coalesceLatest("k", fn);
    expect(fn).toHaveBeenCalledTimes(1);

    firstAttempt.resolve("first");
    await Promise.all([first, triggerA, triggerB]);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("runs the trailing rerun with the latest callback, not the stale one", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const firstAttempt = deferred<string>();
    const fnA = vi.fn(() => firstAttempt.promise);
    const fnB = vi.fn(async () => "b");

    const first = coalesceLatest("k", fnA);
    const marker = coalesceLatest("k", fnB);
    firstAttempt.resolve("a");
    await Promise.all([first, marker]);

    expect(fnA).toHaveBeenCalledTimes(1);
    expect(fnB).toHaveBeenCalledTimes(1);
  });

  it("runs one trailing rerun after a failed execution and clears the registry", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const firstAttempt = deferred<string>();
    let calls = 0;
    const fn = vi.fn(() => {
      calls += 1;
      return calls === 1 ? firstAttempt.promise : Promise.resolve("ok");
    });

    const first = coalesceLatest("k", fn);
    const marker = coalesceLatest("k", fn);
    firstAttempt.reject(new Error("boom"));

    // Errors are never swallowed: both callers observe the rejection.
    await expect(first).rejects.toThrow("boom");
    await expect(marker).rejects.toThrow("boom");
    // The failure scheduled exactly one trailing rerun, and the registry
    // cleared afterwards: a fresh call starts a new execution.
    await expect(coalesceLatest("k", fn)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("starts a fresh execution after the registry entry settles", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const fn = vi.fn(async () => "value");

    await coalesceLatest("k", fn);
    await coalesceLatest("k", fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("settles a mid-flight trigger only after its scheduled trailing rerun", async () => {
    const { coalesceLatest } = await freshCoalesce();
    const firstAttempt = deferred<string>();
    const rerunAttempt = deferred<string>();
    const fn = vi.fn(() =>
      fn.mock.calls.length === 1 ? firstAttempt.promise : rerunAttempt.promise,
    );

    const first = coalesceLatest("k", fn);
    const marker = coalesceLatest("k", fn);
    firstAttempt.resolve("first");

    let markerSettled = false;
    const markerDone = marker.then(() => {
      markerSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The trailing rerun is still in flight: the marker must not settle yet.
    expect(markerSettled).toBe(false);

    rerunAttempt.resolve("second");
    await Promise.all([first, markerDone]);
    expect(markerSettled).toBe(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
