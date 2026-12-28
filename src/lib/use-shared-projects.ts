import * as React from "react";

import { api } from "@/lib/client-api";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

export interface CollaborationStatus {
  enabled: boolean;
  sharedProjectIds: Set<string>;
  refresh: () => void;
}

/**
 * Which projects are shared in this workspace (from the local membership
 * cache), plus whether collaboration is available at all. Refreshed on mount
 * and after every sync cycle so badges track membership changes.
 */
export function useSharedProjects(): CollaborationStatus {
  const [enabled, setEnabled] = React.useState(false);
  const [sharedProjectIds, setSharedProjectIds] = React.useState<Set<string>>(new Set());

  const refresh = React.useCallback(() => {
    api<{ enabled: boolean }>("/api/collaboration/status")
      .then((status) => setEnabled(status.enabled))
      .catch(() => setEnabled(false));
    api<{ projectIds: string[] }>("/api/shared-projects")
      .then((result) => setSharedProjectIds(new Set(result.projectIds)))
      .catch(() => setSharedProjectIds(new Set()));
  }, []);

  React.useEffect(() => {
    refresh();
  }, [refresh]);

  useOnSyncComplete(refresh);

  return { enabled, sharedProjectIds, refresh };
}
