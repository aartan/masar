import * as React from "react";

import { api } from "@/lib/client-api";
import { coalesceLatest } from "@/lib/coalesce-latest";
import type { CollaboratorRole } from "@/lib/viewer-readonly";
import { currentSharedProjectIds, refreshSharedProjects } from "@/lib/use-shared-projects";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

export interface MembershipRefreshResult {
  role: CollaboratorRole | null;
  resolved: boolean;
}

export interface MembershipEventHandlers {
  /** Called for every non-empty profile_changed event (including the current user). */
  onProfileChanged?: (userId: string) => void;
  /** Called after the throttled sync-completion healing pass is due. */
  onSyncComplete?: () => void;
}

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
export function notifyAssignmentDirectoryChanged(projectId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("masar:assignees-changed", { detail: { projectId } }));
}

export function refreshProjectMembership(projectId: string): Promise<MembershipRefreshResult> {
  return coalesceLatest(`project-membership:${projectId}`, async () => {
    const result = await api<MembershipRefreshResult>(
      `/api/projects/${projectId}/members/refresh`,
      { method: "POST" },
    ).catch(() => ({ role: null as CollaboratorRole | null, resolved: false }));
    void refreshSharedProjects();
    if (result.resolved) notifyAssignmentDirectoryChanged(projectId);
    return result;
  });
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
export function useMembershipEvents(handlers: MembershipEventHandlers = {}): void {
  const handlersRef = React.useRef(handlers);
  React.useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  React.useEffect(() => {
    const bridge = window.masarDesktop;
    if (!bridge?.onMembershipChanged) return;
    const offMembership = bridge.onMembershipChanged((event) => {
      if (event.projectId) void refreshProjectMembership(event.projectId);
    });
    // A collaborator's profile picture (or identity) changed: every shared
    // project directory may carry their updated identity, so refresh them
    // all. Rare event; each refresh is coalesced per project.
    const offProfile = bridge.onProfileChanged?.((event) => {
      if (!event.userId) return;
      handlersRef.current.onProfileChanged?.(event.userId);
      for (const projectId of currentSharedProjectIds()) {
        void refreshProjectMembership(projectId);
      }
    });
    return () => {
      offMembership();
      offProfile?.();
    };
  }, []);

  const lastFullRefresh = React.useRef(0);
  useOnSyncComplete(() => {
    const now = Date.now();
    if (now - lastFullRefresh.current < MEMBERSHIP_REFRESH_MIN_INTERVAL_MS) return;
    lastFullRefresh.current = now;
    handlersRef.current.onSyncComplete?.();
    for (const projectId of currentSharedProjectIds()) {
      void refreshProjectMembership(projectId);
    }
  });
}
