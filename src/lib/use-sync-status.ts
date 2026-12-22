import * as React from "react";

import type { SyncStatus } from "@/lib/premium-types";

export function useSyncStatus(): SyncStatus | null {
  const [status, setStatus] = React.useState<SyncStatus | null>(null);

  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!bridge) return;
    let active = true;
    void bridge.getSyncStatus().then((next) => {
      if (active) setStatus(next);
    });
    const unsubscribe = bridge.onSyncStatus((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return status;
}
