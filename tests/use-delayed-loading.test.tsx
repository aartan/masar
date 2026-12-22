// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDelayedLoading } from "@/lib/use-delayed-loading";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useDelayedLoading", () => {
  it("stays hidden until the delay elapses", () => {
    const { result } = renderHook(() => useDelayedLoading(true, 120));

    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(119);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it("hides immediately when loading ends", () => {
    const { result, rerender } = renderHook(
      ({ loading }: { loading: boolean }) => useDelayedLoading(loading, 120),
      { initialProps: { loading: true } },
    );

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(result.current).toBe(true);

    rerender({ loading: false });
    expect(result.current).toBe(false);
  });

  it("re-arms the timer for each loading period", () => {
    const { result, rerender } = renderHook(
      ({ loading }: { loading: boolean }) => useDelayedLoading(loading, 120),
      { initialProps: { loading: true } },
    );

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(result.current).toBe(true);

    rerender({ loading: false });
    rerender({ loading: true });
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(119);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it("is hidden when loading never starts", () => {
    const { result } = renderHook(() => useDelayedLoading(false, 120));
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe(false);
  });
});
