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
