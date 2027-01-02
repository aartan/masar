import * as React from "react";

import { useWorkspace } from "@/components/layout/workspace-provider";
import { api } from "@/lib/client-api";
import { notifyAssignmentDirectoryChanged } from "@/lib/use-membership-refresh";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import { useRevokedAccess } from "@/lib/use-revoked-access";
import { useSharedProjects } from "@/lib/use-shared-projects";
import {
  boardReadOnly,
  canManageProject,
  readOnlyReasonFor,
  type CollaboratorRole,
  type ReadOnlyReason,
} from "@/lib/viewer-readonly";

/**
 * The workspace user's derived access posture for one project — the Access
 * gate (see GLOSSARY.md). Combines the local archived rule, the cached
 * premium Role and the latest sync cycle's revocation state into the values
 * views render. UX only: the premium API enforces every rule server-side.
 */
export interface ProjectAccess {
  /** Cached premium Role, or null when the project resolved as unshared.
   *  With `resolved` false the null carries no meaning: an unresolved Role
   *  must never be read as an unshared project. */
  role: CollaboratorRole | null;
  /** Whether `role` reflects a settled lookup (cache hit or resolved
   *  fetch). False gates as read-only. */
  resolved: boolean;
  /** The most recent completed sync cycle revoked access to the project. */
  revoked: boolean;
  /** The containing project is archived — a local rule, distinct from the
   *  premium Role. */
  archived: boolean;
  readOnly: boolean;
  reason: ReadOnlyReason;
  /** Viewers may comment; archived and revoked projects never do. */
  canComment: boolean;
  /** Owner-only project management. Never true while unresolved: the
   *  unshared fallback is only granted after a settled lookup. */
  canManage: boolean;
  isViewer: boolean;
}

/**
 * Derives the Access gate for a project. Shared projects derive their role
 * from the shared-projects store, which is authoritatively refreshed on
 * realtime membership events and every sync completion; a removed member has
 * no role entry and therefore stays read-only. Unshared projects fall back to
 * the role endpoint, which also serves as the pre-store fallback (the
 * SQLite-backed membership cache resolves correctly at first paint). Once a
 * project has been shared this session, removal must not flip it back to the
 * "unshared local project" fallback — revoked members stay read-only.
 */
export function useProjectAccess(projectId: string | null | undefined): ProjectAccess {
  const { projects } = useWorkspace();
  const { sharedProjectIds, roles } = useSharedProjects();
  const revoked = useRevokedAccess(projectId);
  const [viewerRole, setViewerRole] = React.useState<CollaboratorRole | null>(null);
  const [roleResolved, setRoleResolved] = React.useState(false);
  const [roleRefreshToken, setRoleRefreshToken] = React.useState(0);

  const isSharedProject = projectId != null && sharedProjectIds.has(projectId);
  // Once a project has been shared this session, removal must not flip it
  // back to the "unshared local project" fallback (which would treat the
  // stale cached editor role as editable). Revoked members stay read-only.
  // Render-phase state sync, same pattern as the prev-prop syncs in pages.
  const [everShared, setEverShared] = React.useState(false);
  if (isSharedProject && !everShared) setEverShared(true);
  const treatAsShared = isSharedProject || everShared;
  const storeRole = projectId != null ? roles.get(projectId) : undefined;
  const role: CollaboratorRole | null = treatAsShared ? (storeRole ?? null) : viewerRole;
  const resolved = treatAsShared ? projectId != null && roles.has(projectId) : roleResolved;

  // Shared-project viewers see the space read-only but may still comment.
  // Unknown permission state (null while unresolved) renders read-only. For
  // shared projects this endpoint only serves as the pre-store fallback.
  React.useEffect(() => {
    if (!projectId || sharedProjectIds.has(projectId)) return;
    let cancelled = false;
    api<{ role: string | null; resolved: boolean }>(`/api/projects/${projectId}/role`)
      .then((result) => {
        if (!cancelled) {
          setViewerRole((result.role as CollaboratorRole | null) ?? null);
          setRoleResolved(result.resolved);
          if (result.resolved && result.role) {
            notifyAssignmentDirectoryChanged(projectId);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setViewerRole(null);
          setRoleResolved(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, roleRefreshToken, sharedProjectIds]);

  useOnSyncComplete(() => {
    // Membership may have changed (acceptance, role change, revocation): the
    // read-only state must never go stale.
    setRoleRefreshToken((value) => value + 1);
  });

  const archived =
    projectId != null
      ? (projects.find((project) => project.id === projectId)?.archived ?? false)
      : false;

  const readOnly =
    revoked ||
    boardReadOnly({
      archived,
      role,
      resolved,
    });
  const reason = readOnlyReasonFor({
    archived,
    role,
    resolved,
    revoked,
  });
  const canComment = !archived && !revoked;
  const canManage = canManageProject(role, resolved);
  const isViewer = role === "viewer";

  return { role, resolved, revoked, archived, readOnly, reason, canComment, canManage, isViewer };
}
