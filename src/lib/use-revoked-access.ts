import { useSyncStatus } from "@/lib/use-sync-status";

/**
 * True when the most recent completed sync cycle revoked access to the given
 * project. The owning view freezes editing, shows the access-removed notice
 * and navigates away on acknowledgement. The server remains authoritative:
 * any local write is still rejected by the sync API even if the UI lags.
 */
export function useRevokedAccess(projectId: string | null | undefined): boolean {
  const status = useSyncStatus();
  if (!projectId) return false;
  return (status?.revokedProjectIds ?? []).includes(projectId);
}
