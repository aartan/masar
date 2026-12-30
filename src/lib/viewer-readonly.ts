export type CollaboratorRole = "owner" | "editor" | "viewer";

export interface BoardReadOnlyInput {
  /** Whether the containing project is archived. */
  archived: boolean;
  /** The workspace user's cached role, or null when unshared/unknown. */
  role: CollaboratorRole | null;
  /** Whether the role has been resolved (cache hit or authoritative fetch). */
  resolved: boolean;
}

/**
 * Whether a space must render read-only. Unknown permission state always
 * defaults to read-only: an unresolved role must never enable editing.
 * Viewers are read-only; editors, owners and resolved unshared projects
 * (role null after a successful resolution) are editable. Archived projects
 * stay read-only regardless of role.
 */
export function boardReadOnly(input: BoardReadOnlyInput): boolean {
  if (input.archived) return true;
  if (!input.resolved) return true;
  return input.role === "viewer";
}

export type ReadOnlyReason = "archived" | "viewer" | "revoked" | "unknown" | null;

/**
 * Why a space is read-only. Readonly permission must never be presented as
 * archival: views badge or explain the state from this reason instead of
 * assuming every read-only space is archived.
 */
export function readOnlyReasonFor(
  input: BoardReadOnlyInput & { revoked: boolean },
): ReadOnlyReason {
  if (input.revoked) return "revoked";
  if (input.archived) return "archived";
  if (!input.resolved) return "unknown";
  if (input.role === "viewer") return "viewer";
  return null;
}

/** Short badge text for each read-only reason. */
export function readOnlyLabel(reason: Exclude<ReadOnlyReason, null>): string {
  switch (reason) {
    case "archived":
      return "Read-only (archived)";
    case "viewer":
      return "Read-only";
    case "revoked":
      return "Access revoked";
    case "unknown":
      return "Read-only";
  }
}

/** Longer explanation shown where a read-only state blocks an edit. */
export function readOnlyExplanation(reason: Exclude<ReadOnlyReason, null>): string {
  switch (reason) {
    case "archived":
      return "Archived project — this task is read-only. Restore the project to make changes.";
    case "viewer":
      return "You have read-only access to this project.";
    case "revoked":
      return "Your access to this project was revoked.";
    case "unknown":
      return "This task is read-only.";
  }
}

/**
 * Whether project-management actions should be offered (rename, archive,
 * restore, delete, collaborator management). Owner-only for shared projects;
 * a resolved unshared project (`role` null) is owned by definition. An
 * unresolved Role never implicitly grants owner permissions. UX only — the
 * premium API enforces the same rule server-side. Part of the Access gate:
 * callers normalise their role source into `(role, resolved)` and share this
 * one predicate instead of re-deriving "unshared = owned".
 */
export function canManageProject(
  role: CollaboratorRole | null | undefined,
  resolved: boolean,
): boolean {
  if (role === "owner") return true;
  if (!resolved) return false;
  return role === null;
}
