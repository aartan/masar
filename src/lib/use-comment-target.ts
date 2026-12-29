"use client";

import * as React from "react";

/**
 * Comment-target state for notification deep-links.
 *
 * The target arrives through a URL query parameter (`?comment=`), but board
 * and sheet interactions rewrite the URL with raw `history.replaceState`,
 * which React Router's `useSearchParams` does not observe. A prop-derived
 * value is therefore stale after the URL is cleared. The component owns the
 * truth instead:
 *
 * - initialises from the mount-time prop (a real navigation deep-link),
 * - follows prop *value changes* (a new deep-link arriving while mounted),
 * - is cleared when the owning surface closes or a task is opened normally.
 *
 * A re-render carrying the same prop value is never treated as a new
 * navigation, so a cleared target can never scroll or highlight a later
 * manual open.
 */
export function useCommentTarget(propTarget: string | null | undefined): {
  target: string | null;
  clear: () => void;
} {
  const [target, setTarget] = React.useState(propTarget ?? null);
  const [prevPropTarget, setPrevPropTarget] = React.useState(propTarget ?? null);
  if ((propTarget ?? null) !== prevPropTarget) {
    setPrevPropTarget(propTarget ?? null);
    setTarget(propTarget ?? null);
  }
  const clear = React.useCallback(() => setTarget(null), []);
  return { target, clear };
}
