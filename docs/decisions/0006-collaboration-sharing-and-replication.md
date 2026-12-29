# 0006 — Collaboration: project sharing and hub-and-spoke replication

- **Status:** accepted
- **Date:** 2026-12-28

## Context

Multi-user collaboration must extend the online account experience without
replacing the local-first architecture. Today every entity carries a single
`owner_id`, sync scopes data per account (one server-side workspace per user
with monotonic per-workspace revisions), and causal conflict resolution
(`decideChange`) operates within a single workspace. A shared project needs
one authoritative copy with several member replicas, while the desktop wire
protocol, per-account cursors and conflict guarantees must be preserved.

## Decision

**Project-level sharing with hub-and-spoke replication.** The owner's
workspace holds the authoritative rows of a shared project; the server
replicates them into every member's workspace. Members' devices keep syncing
against their own workspace — the desktop wire protocol is unchanged.

- Replicated rows carry provenance: `source_workspace_id` (the authoritative
  workspace) and `source_revision` (the snapshot's revision there), alongside
  their own member-workspace revision.
- A member's push targeting shared-project entities is **routed** to the
  authoritative workspace, where `decideChange` runs against the authoritative
  row with a **translated base revision**:
  - base equals the member's replicated row revision → map to
    `source_revision` (the member saw the latest replicated snapshot);
  - base equals `source_revision` directly (A-space base written locally after
    a "keep cloud" conflict resolution) → use as-is;
  - anything else → stale → conflict.
    Both spaces resolve to the same authoritative check, so causality is
    preserved in every path through the desktop code, unmodified.
- Accepted changes are stamped and stored in the authoritative workspace with
  the originator's device provenance (`last_client_id`/`client_sequence`/
  `payload_hash`), preserving same-device ordering and payload-hash retry
  detection across the routing boundary. Accepted revisions returned to the
  pusher are the **member-workspace** revisions of the replicated rows.
- Replication fans out transactionally to every member workspace; workspace
  row locks are taken in sorted workspace-id order to avoid deadlocks.
- A stale-base push creates the conflict in the **pushing member's** inbox,
  with the winning snapshot from the authoritative workspace and an
  A-space `server_revision`; `getConflict` returns the authoritative current
  state for routed conflicts. Resolution routes correctly: "local" re-pushes
  with the A-space base; "cloud" applies the winner locally.
- Whiteboards keep last-write-wins by arrival in the authoritative domain.
- Lifecycle: acceptance bulk-replicates the project; remove/leave/transfer/
  delete fan out tombstones; restore strips other-owned replicated rows from
  the payload and re-replicates authoritative rows afterwards.
- Permissions are enforced during routing per entity type and role (viewers
  may only push comments; editors may not mutate the project entity; owner
  moderates comments); comment author identity is server-assigned and
  author-scoped edit/delete is enforced at routing time.
- Membership and invitations are server-authoritative (new tables and REST
  endpoints); the desktop holds a local membership cache for offline gating
  and never relies on UI-only enforcement.

### Validation evidence (code inspection)

The mechanism was validated against the actual implementations before
approval: `masar-api/src/sync/changes.ts` (`decideChange`), `masar-api/src/
sync/service.ts` (push/pull/conflict/restore), `masar/src/sync/local.ts`
(acks, `applyCloudConflict`, `keepLocalConflict`) and `desktop/src/premium/
sync-engine.ts` (push/pull orchestration). Key findings:

- `decideChange`'s causal proof (`base === existing.revision`) survives base
  translation; same-client and payload-hash rules operate on provenance
  carried by the authoritative row.
- `applyCloudConflict` writes the conflict's `winning_revision` (A-space) into
  `sync_entity_revisions`, so subsequent outbox bases for that entity are in
  A-space while normal acks store B-space revisions — the dual-space mapping
  rule above handles both.
- `keepLocalConflict` re-pushes with `base_revision = latestRevision`
  (A-space), accepted in the authoritative domain only if unchanged since.
- The validation test matrix (in `docs/plans/collaboration-implementation-
plan.md`) proves each scenario, including concurrent edits, extended offline
  periods, mid-flight ownership transfer, revocation during offline editing,
  restore, and dual-space bases. The existing causal-resolution suites must
  pass unchanged — no guarantee is weakened.

## Amended

An earlier version of this ADR described shared-project rows carrying the
owner's mirror user as `owner_id` (an `applyUpsert` change). Implementation
settled on a different representation: local rows keep the workspace-scoped
`owner_id` (so every existing read path works unchanged), and the **local
membership cache** (`project_memberships`) is the source of truth for the
shared badge, collaborator identities and role gating — the premium API
remains the authority. The user-visible invariants are identical: the
original owner's identity is preserved (through the members list), shared
projects never become independently owned copies (server-side routing and
revocation tombstones), and viewer gating is enforced locally at the same
choke points plus authoritatively on the server.

## Consequences

- The server gains routing/replication machinery (provenance columns,
  fan-out, permission checks); the desktop sync client is unchanged.
- `workspace_entities` rows multiply by membership count; acceptable at the
  intended scale (small teams), revisit if sharing becomes large.
- Revision provenance becomes a documented invariant for any future sync
  change; the dual-space base rule is part of the contract.
- Team workspaces remain possible later: the membership/role model is
  forward-compatible; this ADR deliberately does not introduce project-scoped
  revisions (rejected as invasive — see the implementation plan's
  alternatives).
