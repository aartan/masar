import * as React from "react";

export function useOnSyncComplete(callback: () => void): void {
  const callbackRef = React.useRef(callback);
  React.useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!bridge) return;
    let previousPhase = "";
    return bridge.onSyncStatus((status) => {
      const completed = previousPhase === "syncing" && status.phase === "idle";
      previousPhase = status.phase;
      if (completed) callbackRef.current();
    });
  }, []);
}
