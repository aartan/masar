import * as React from "react";

/** So fast local reads do not flash a skeleton. */
export function useDelayedLoading(loading: boolean, delay = 120): boolean {
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (!loading) {
      setVisible(false);
      return;
    }

    const timer = window.setTimeout(() => setVisible(true), delay);
    return () => window.clearTimeout(timer);
  }, [loading, delay]);

  return loading && visible;
}
