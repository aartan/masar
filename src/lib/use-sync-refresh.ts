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
    // A workspace switch reloads the window mid-cycle, so a sync can have
    // started before this page existed and its `syncing` broadcast died with
    // the old document. Seed the previous phase from the snapshot so an idle
    // that follows still counts as a completion. Broadcasts win over the
    // snapshot: once the listener has observed anything, the stream is
    // authoritative (and ordered).
    void bridge.getSyncStatus().then((status) => {
      if (previousPhase === "") previousPhase = status.phase;
    });
    return bridge.onSyncStatus((status) => {
      const completed = previousPhase === "syncing" && status.phase === "idle";
      previousPhase = status.phase;
      if (completed) callbackRef.current();
    });
  }, []);
}
