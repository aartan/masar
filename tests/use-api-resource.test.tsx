// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useApiResource } from "@/lib/use-api-resource";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useApiResource", () => {
  it("exposes loading until the load resolves, then the data", async () => {
    const gate = deferred<string>();
    const { result } = renderHook(() => useApiResource("k", () => gate.promise));

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeNull();

    await act(async () => {
      gate.resolve("payload");
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBe("payload");
    expect(result.current.error).toBeNull();
  });

  it("surfaces the error message when the load rejects", async () => {
    const gate = deferred<string>();
    const { result } = renderHook(() => useApiResource("k", () => gate.promise, "Default error"));

    await act(async () => {
      gate.reject(new Error("boom"));
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBe("boom");
  });

  it("falls back to the provided message for non-Error rejections", async () => {
    const gate = deferred<string>();
    const { result } = renderHook(() => useApiResource("k", () => gate.promise, "Default error"));

    await act(async () => {
      gate.reject("unknown failure");
    });

    expect(result.current.error).toBe("Default error");
  });

  it("retry reloads and replaces the error with the data", async () => {
    let calls = 0;
    const { result } = renderHook(() =>
      useApiResource("k", () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error("first fails")) : Promise.resolve("ok");
      }),
    );

    await waitFor(() => expect(result.current.error).toBe("first fails"));

    act(() => {
      result.current.retry();
    });
    expect(result.current.loading).toBe(true);

    await waitFor(() => expect(result.current.data).toBe("ok"));
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(calls).toBe(2);
  });

  it("refetches when the key changes and drops the stale response", async () => {
    const gates: Record<string, Deferred<string>> = {};
    const load = (key: string) => {
      gates[key] = deferred<string>();
      return gates[key]!.promise;
    };

    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useApiResource(key, () => load(key)),
      {
        initialProps: { key: "a" },
      },
    );

    await act(async () => {
      gates["a"]!.resolve("data-a");
    });
    expect(result.current.data).toBe("data-a");

    rerender({ key: "b" });
    expect(result.current.loading).toBe(true);

    // The stale response for "a" must not clobber the pending "b" request.
    await act(async () => {
      gates["a"]!.resolve("late-a");
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();

    await act(async () => {
      gates["b"]!.resolve("data-b");
    });
    expect(result.current.data).toBe("data-b");
    expect(result.current.loading).toBe(false);
  });

  it("refresh updates the data without flipping loading", async () => {
    let calls = 0;
    const { result } = renderHook(() =>
      useApiResource("k", async () => {
        calls += 1;
        return `payload-${calls}`;
      }),
    );

    await waitFor(() => expect(result.current.data).toBe("payload-1"));

    let refreshed: string | null = null;
    await act(async () => {
      refreshed = await result.current.refresh();
    });

    expect(refreshed).toBe("payload-2");
    expect(result.current.data).toBe("payload-2");
    expect(result.current.loading).toBe(false);
  });

  it("refresh keeps the current data when the background load fails", async () => {
    let calls = 0;
    const { result } = renderHook(() =>
      useApiResource("k", () => {
        calls += 1;
        return calls === 1 ? Promise.resolve("initial") : Promise.reject(new Error("bg fail"));
      }),
    );

    await waitFor(() => expect(result.current.data).toBe("initial"));

    let refreshed: string | null = null;
    await act(async () => {
      refreshed = await result.current.refresh();
    });

    expect(refreshed).toBeNull();
    expect(result.current.data).toBe("initial");
    expect(result.current.error).toBeNull();
  });
});
