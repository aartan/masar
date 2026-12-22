import * as React from "react";

/** So fast local reads do not flash a skeleton. */
export function useDelayedLoading(loading: boolean, delay = 120): boolean {
  const [fired, setFired] = React.useState(false);
  const [prevLoading, setPrevLoading] = React.useState(loading);

  // Reset the flag synchronously during render when `loading` changes, so no
  // render can show a stale timer from a previous loading period.
  if (prevLoading !== loading) {
    setPrevLoading(loading);
    setFired(false);
  }

  React.useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setFired(true), delay);
    return () => window.clearTimeout(timer);
  }, [loading, delay]);

  return loading && fired;
}
