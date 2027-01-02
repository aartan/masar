import * as React from "react";

import { api } from "@/lib/client-api";
import { coalesceLatest } from "@/lib/coalesce-latest";
import type { CollaboratorRole } from "@/lib/server/premium-collaboration";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";

export interface PendingSharedProject {
  projectId: string;
  name: string;
}

export interface SharedInvite {
  id: string;
  projectId: string;
  projectName: string;
  email: string;
  role: string;
  inviterName: string;
  expiresAt: number | null;
}

export interface CollaborationStatus {
  enabled: boolean;
  /** True once the shared-project list has been fetched successfully at
   *  least once. False while the store is unresolved (first load in flight
   *  or failed): an unresolved store must never be read as "no shared
   *  projects". */
  loaded: boolean;
  sharedProjectIds: Set<string>;
  /** Project ids with at least one active non-owner member. */
  collaboratorProjectIds: Set<string>;
  /** Accepted memberships whose project has not replicated locally yet. */
  pendingProjects: PendingSharedProject[];
  /** Pending invitations addressed to this workspace user. */
  invites: SharedInvite[];
  /** The workspace user's cached role per shared project. */
  roles: Map<string, CollaboratorRole>;
  refresh: () => void;
}

/**
 * Module-level store so every consumer (sidebar, banner, notification centre,
 * project page) sees the same membership state: accepting an invitation in
 * one place updates the sidebar immediately and hides the invitation
 * everywhere. Refreshed on mount and after every sync cycle; callers refresh
 * explicitly after acceptance or decline.
 */
const EMPTY: Omit<CollaborationStatus, "refresh"> = {
  enabled: false,
  loaded: false,
  sharedProjectIds: new Set<string>(),
  collaboratorProjectIds: new Set<string>(),
  pendingProjects: [],
  invites: [],
  roles: new Map<string, CollaboratorRole>(),
};

let current: Omit<CollaborationStatus, "refresh"> = EMPTY;
const listeners = new Set<() => void>();

/** The workspace user's currently cached shared project ids (module store). */
export function currentSharedProjectIds(): Set<string> {
  return current.sharedProjectIds;
}

/** Subscribe to collaboration availability without triggering a fetch. */
export function useCollaborationEnabled(): boolean {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current.enabled,
    () => false,
  );
}

export function refreshSharedProjects(): Promise<void> {
  return coalesceLatest("shared-projects", async () => {
    try {
      const status = await api<{ enabled: boolean }>("/api/collaboration/status").catch(() => null);
      const enabled = status?.enabled ?? false;
      const [shared, invites] = await Promise.all([
        api<{
          projectIds: string[];
          collaboratorProjectIds: string[];
          pendingProjects: PendingSharedProject[];
          roles: Array<{ projectId: string; role: CollaboratorRole }>;
        }>("/api/shared-projects").catch(() => null),
        // The invite proxy requires a premium session; never call it in a
        // workspace without collaboration enabled.
        enabled ? api<{ invites: SharedInvite[] }>("/api/invites").catch(() => null) : null,
      ]);
      const nextSharedIds = shared ? new Set(shared.projectIds) : current.sharedProjectIds;
      const nextCollaboratorIds = shared
        ? new Set(shared.collaboratorProjectIds ?? [])
        : current.collaboratorProjectIds;
      current = {
        enabled,
        loaded: shared !== null || current.loaded,
        sharedProjectIds: nextSharedIds,
        collaboratorProjectIds: nextCollaboratorIds,
        pendingProjects: shared?.pendingProjects ?? [],
        // A transient fetch failure keeps the previous roles, shared ids and
        // collaborator ids: wiping them would reopen owner actions for viewers
        // and must never happen on a failed refresh. First load failure stays
        // unresolved.
        roles: shared
          ? new Map((shared.roles ?? []).map((entry) => [entry.projectId, entry.role]))
          : current.roles,
        // A transient invite-fetch failure keeps the previous list rather than
        // hiding the banner. Invitations for projects the user is already a
        // member of are consumed: filter them locally so a lagging premium
        // list cannot resurrect an accepted invitation.
        invites: (invites?.invites ?? current.invites).filter(
          (invite) => !nextSharedIds.has(invite.projectId),
        ),
      };
      for (const listener of listeners) listener();
    } catch {
      // The individual fetches above already degrade to the previous cached
      // state; nothing else can throw. This guarantee keeps the refresh
      // promise from ever rejecting, for the first caller and for callers
      // chained onto a trailing rerun alike.
    }
  });
}

export function useSharedProjects(): CollaborationStatus {
  const [snapshot, setSnapshot] = React.useState(current);

  React.useEffect(() => {
    const listener = () => setSnapshot(current);
    listeners.add(listener);
    void refreshSharedProjects();
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useOnSyncComplete(() => {
    void refreshSharedProjects();
  });

  return { ...snapshot, refresh: () => void refreshSharedProjects() };
}
