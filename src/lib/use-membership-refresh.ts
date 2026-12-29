import * as React from "react";

import { api } from "@/lib/client-api";
import type { CollaboratorRole } from "@/lib/viewer-readonly";
import { currentSharedProjectIds, refreshSharedProjects } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

export interface MembershipRefreshResult {
  role: CollaboratorRole | null;
  resolved: boolean;
}

const refreshPromises = new Map<string, Promise<MembershipRefreshResult>>();
const refreshRerun = new Set<string>();

/**
 * Refresh one project's membership cache from the premium API (authoritative)
 * and republish the shared-project store. Coalesced per project so parallel
 * triggers (SSE event + sync completion) issue one premium round-trip; a
 * trigger arriving while the refresh is in flight schedules exactly one
 * trailing refresh so a role change that committed mid-request is never
 * missed. A failure keeps the previous cached state (`resolved: false` only
 * when the lookup could not complete); the premium API remains the write
 * authority.
 */
export function refreshProjectMembership(projectId: string): Promise<MembershipRefreshResult> {
  const existing = refreshPromises.get(projectId);
  if (existing) {
    refreshRerun.add(projectId);
    return existing;
  }
  const run = (async () => {
    const result = await api<MembershipRefreshResult>(
      `/api/projects/${projectId}/members/refresh`,
      { method: "POST" },
    ).catch(() => ({ role: null as CollaboratorRole | null, resolved: false }));
    void refreshSharedProjects();
    return result;
  })().finally(() => {
    refreshPromises.delete(projectId);
    if (refreshRerun.delete(projectId)) {
      void refreshProjectMembership(projectId);
    }
  });
  refreshPromises.set(projectId, run);
  return run;
}

const MEMBERSHIP_REFRESH_MIN_INTERVAL_MS = 30_000;

/**
 * Durable notification-driven membership refresh: `role_changed`, `removed`
 * and `owner_transferred` notification rows are the persisted record of a
 * permission change (SSE has no replay store), so each unseen one refreshes
 * its project's membership cache exactly once.
 */
const seenNotificationTriggers = new Set<string>();
export function refreshMembershipForNotification(notificationId: string, projectId: string): void {
  if (seenNotificationTriggers.has(notificationId)) return;
  seenNotificationTriggers.add(notificationId);
  void refreshProjectMembership(projectId);
}

/**
 * Keep membership/permission state fresh across the app:
 * - realtime `membership_changed` events refresh exactly the affected project;
 * - every sync completion refreshes all shared projects at most every 30 s,
 *   healing events missed while offline (SSE has no replay store), and
 * - a `role_changed`/`removed`/`owner_transferred` notification in the fetched
 *   list triggers the same targeted refresh (durable record of the change).
 * Mount once at the layout level.
 */
export function useMembershipEvents(): void {
  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!bridge?.onMembershipChanged) return;
    return bridge.onMembershipChanged((event) => {
      if (event.projectId) void refreshProjectMembership(event.projectId);
    });
  }, []);

  const lastFullRefresh = React.useRef(0);
  useOnSyncComplete(() => {
    const now = Date.now();
    if (now - lastFullRefresh.current < MEMBERSHIP_REFRESH_MIN_INTERVAL_MS) return;
    lastFullRefresh.current = now;
    for (const projectId of currentSharedProjectIds()) {
      void refreshProjectMembership(projectId);
    }
  });
}
