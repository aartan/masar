// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useCommentTarget } from "@/lib/use-comment-target";

/**
 * Comment targeting is derived from URL query parameters, but the board
 * clears those parameters with raw history.replaceState (which React Router
 * does not observe). The component therefore owns a target state that:
 * - initialises from the mount-time prop (notification deep-link),
 * - follows later prop changes (a new deep-link while mounted),
 * - is cleared when the surface closes or a task is opened normally,
 * so a consumed target can never scroll or highlight a later manual open.
 */
describe("useCommentTarget", () => {
  it("initialises from the deep-link target", () => {
    const { result } = renderHook(() => useCommentTarget("comment-1"));
    expect(result.current.target).toBe("comment-1");
  });

  it("clears on explicit clear (sheet close / normal task open)", () => {
    const { result } = renderHook(() => useCommentTarget("comment-1"));
    act(() => {
      result.current.clear();
    });
    expect(result.current.target).toBeNull();
    // Clearing twice must stay stable (no state churn).
    act(() => {
      result.current.clear();
    });
    expect(result.current.target).toBeNull();
  });

  it("follows a new deep-link target arriving while mounted", () => {
    const { result, rerender } = renderHook(
      ({ target }: { target: string | null }) => useCommentTarget(target),
      { initialProps: { target: "comment-1" } },
    );
    rerender({ target: "comment-2" });
    expect(result.current.target).toBe("comment-2");
  });

  it("clears when the prop target disappears (URL param removed)", () => {
    const { result, rerender } = renderHook(
      ({ target }: { target: string | null }) => useCommentTarget(target),
      { initialProps: { target: "comment-1" as string | null } },
    );
    rerender({ target: null });
    expect(result.current.target).toBeNull();
  });

  it("keeps a cleared target cleared when a stale prop reappears", () => {
    const { result, rerender } = renderHook(
      ({ target }: { target: string | null }) => useCommentTarget(target),
      { initialProps: { target: "comment-1" as string | null } },
    );
    act(() => {
      result.current.clear();
    });
    rerender({ target: "comment-1" });
    // A new render with the same prop value is not a new navigation: the
    // user's manual clear must win over re-renders of a stale URL state.
    expect(result.current.target).toBeNull();
  });
});
