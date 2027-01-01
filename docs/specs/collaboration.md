# Collaboration — Approved Specification

- **Status:** approved implementation baseline
- **Date:** 2026-12-28
- **Approved:** by product owner, after requirements clarification (grilling)
  and review of the architecture, test matrix, revocation policy and rollout
  strategy below.
- **Binding:** this document is the implementation baseline. Any **material
  deviation** from the agreed scope or architecture must be brought to the
  product owner for approval before implementation.
- **Related documents:**
  - `docs/decisions/0006-collaboration-sharing-and-replication.md` — hub-and-spoke
    replication architecture and revision mapping.
  - `docs/decisions/0007-collaboration-lifecycle-and-rollout.md` — revocation and
    data-retention policy, ownership/deletion invariants, notification delivery,
    deployment strategy.
  - `docs/plans/collaboration-implementation-plan.md` — implementation increments,
    validation test matrix, risks and alternatives.
  - Sibling repo `masar-api`: `docs/specs/collaboration.md` (pointer),
    `docs/decisions/0006-collaboration-server-replication.md` (server side).

## 1. Scope and operating boundaries

Collaboration extends Masar's **online account experience only**. It is a
natural extension of the existing architecture: SQLite stays the local source
of truth, the existing async sync remains authoritative for data transfer and
reconciliation, existing conflict resolution is reused, and real-time is a
lightweight notification trigger for sync.

- Offline workspaces: unchanged. No new tables written, no new routes
  exercised, no authentication, subscription or collaboration dependencies.
- Online single-user accounts: unchanged unless the user joins or creates a
  shared project.
- Offline workspace data must never be exposed through collaboration.
- Migration/conversion between offline and online workspaces stays out of
  scope.

### Design decisions (agreed, in order)

| #   | Decision                                                                                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Project-level sharing; schema stays forward-compatible for team workspaces later                                                                                                                                            |
| 2   | Shared projects appear in the collaborator's existing account workspace as normal local-first projects (full SQLite replica, offline editing), visually distinguished, original owner identity preserved                    |
| 3   | Fixed roles **Owner / Editor / Viewer**, per project, applying to all nested content; exactly one owner; viewers can comment; comments are editable and deletable by their author only, regardless of project role          |
| 4   | **All participants premium**; the existing per-caller Stripe entitlement gate stays untouched; no carve-outs, no free collaborator access, no role-based billing                                                            |
| 5   | **Email invitations**, server-managed: pending → accept/decline, 7-day expiry, cancel/resend, dedupe; claimable only by the matching authenticated account; premium required at acceptance                                  |
| 6   | Comments: **server-assigned author identity** (never client-claimed), comments on **tasks, whiteboards and notes**, **threaded replies**; mentions deferred                                                                 |
| 7   | **In-app notifications**: comment-on-your-content, reply-to-your-comment, invite received, role changed, removed from project; unread badge, click-through; deferred: mentions, activity feed, presence, typing, email/push |
| 8   | **SSE (managed by the Electron main process) + 60 s polling fallback**; events are sync triggers, never data                                                                                                                |
| 9   | **Immediate ownership transfer** (previous owner becomes Editor); account deletion blocked while owning shared projects; the exactly-one-owner invariant is absolute                                                        |
| 10  | **Soft-delete** of parent comments with replies (placeholder body, replies preserved); leaf comments use existing tombstones                                                                                                |

## 2. Functional requirements

### 2.1 Sharing and access management

- Project owners invite collaborators by **email address**; invitations are
  created and managed server-side, associated with project, invitee email,
  inviter, role and expiry (default 7 days). Sending an invitation never grants
  access; access is granted only by successful acceptance.
- Invitations support: expiration, cancellation, resend, duplicate prevention,
  correct handling of existing members, and rejection of expired, cancelled or
  consumed invitations. Only the account whose email matches may claim.
- Accepting requires an active premium subscription (server-validated). Free
  users may receive invitations but must subscribe before accepting.
- Members can **leave** (except the owner); the owner can **remove** any
  member and **change roles**; membership state is server-authoritative.
- **Roles** (project-level, apply to folders, spaces, tasks, notes,
  whiteboards and all other content; no per-entity permissions):
  - **Owner** — exactly one per project. Full access; invites/removes
    collaborators; changes roles; transfers ownership; deletes the project.
    Comment edits and deletes remain author-only; project ownership grants no
    moderation rights over other authors' comments.
  - **Editor** — full read/write on project content; comments; edits/deletes
    own comments.
  - **Viewer** — read-only; can comment; edits/deletes own comments.
- **Ownership transfer** is immediate and owner-initiated to any accepted
  member (recipient eligibility validated server-side, including active
  premium); previous owner becomes Editor; other members unchanged; atomic and
  transactional; participants notified; recorded in audit history. The project
  must always have exactly one valid owner.
- **Account deletion is blocked** while the account owns shared projects; the
  user must transfer or delete them first. No automatic transfer, no
  cascade-deletion on account deletion.
- The role model stays extensible for future custom roles or team permissions,
  but none are implemented now and no generic permission framework is
  introduced.

### 2.2 Comments and communication

- Every comment has an author identity **assigned and validated server-side**;
  client-supplied author identity is never trusted. Author name/avatar display
  where available. Only the comment's author can edit or delete it, regardless
  of project role; project owners, editors and viewers have no moderation
  override. Legacy comments without an author id are mutable only in an
  unshared single-user workspace; in shared projects authorship cannot be
  established and mutation is denied.
- Comments exist on **tasks, whiteboards and notes**. Existing task comments
  are reused and extended; BlockNote's built-in comment capabilities are
  investigated for notes; whiteboards get a comments sidebar with pinned
  markers. UX is kept consistent across content types where practical.
  **Investigation outcome (2026-12-28):** BlockNote's built-in comment UI is
  experimental and coupled to its server collaboration model, so notes use
  the same shared comments panel as whiteboards instead — one consistent
  surface, one sync path.
- **Threaded replies** on all comment types: parent-child relationship in the
  data model, author identity and timestamps on replies, replies preserved
  when a parent is deleted (soft-delete placeholder), invalid reply
  relationships (cross-project, cross-entity) rejected.
- **Edited status** is an explicit comment marker, distinct from the
  server-owned synchronization `updated_at`. New comments start unedited; only
  a genuine body change marks them edited, and the marker survives refresh,
  sync, replication, backups and imports. Older clients and backups without
  the marker remain compatible and default to unedited.
- Legacy comments migrate without fabricated identities: existing rows keep
  their author string and gain `author_id = null`; new comments carry identity.
- Existing offline comment behaviour is preserved.

### 2.3 Notifications and awareness

- In-app notification centre covering: comment on content you created, reply
  to your comment, invitation received, role changed, removed from a project.
- Unread badge in the sidebar; mark individual/all as read; clicking a
  notification navigates to the relevant project and content where accessible;
  each notification shows type, actor, context and timestamp.
- Notifications are persisted server-side, scoped to the recipient, retrieved
  through the existing sync/polling mechanisms, and deduplicated against
  retries/replays. Read and dismissed state is cloud-persisted per account,
  monotonic, and restored on a fresh installation (API ADR 0007).
- **Deferred** (designed-for, not built): @mention notifications, project
  activity feed, user presence, typing indicators, email and push
  notifications.

### 2.4 Real-time delivery

- Authenticated per-user SSE endpoint on `masar-api` publishes lightweight
  events (`project_changed`, `notification`, `membership_changed` — with ids
  only). Events never contain authoritative data and never bypass sync.
- The Electron main process owns the SSE connection, reconnects with backoff
  on interruption/sleep/wake/network change/auth expiry, triggers the existing
  incremental sync pipeline on project-change events, and forwards
  notification updates to the renderer over the preload bridge.
- Missed events are recovered through the existing incremental sync cursors;
  the 60 s polling interval remains as fallback. Events are coalesced/
  debounced; redundant concurrent syncs avoided.
- No WebSockets, CRDTs, OT, Redis, message brokers or separate real-time
  replication. Single-instance deployment assumption retained.

## 3. Workspace mode boundaries (offline vs online)

- Offline workspace: operates exactly as today — no account, no subscription,
  no network. No collaboration code paths execute (gated on premium mirror
  scope; see ADR 0007).
- Online account: shared projects live in the member's account workspace as
  normal projects with full local-first behaviour: local SQLite replica,
  offline editing subject to role, sync through the existing pipeline.
- Shared projects never become independently owned copies; revocation removes
  the local replica through replicated tombstones (see ADR 0007 for the
  unsynced-edit retention policy).

## 4. Synchronisation and conflict resolution

- Authoritative data for a shared project lives in the **owner's workspace**;
  the server replicates it into every member's workspace (hub-and-spoke). The
  desktop wire protocol and per-account cursors stay unchanged.
- Existing causal conflict resolution (`decideChange`) is reused in the
  authoritative domain via a server-side revision mapping; conflicts surface
  in the affected member's inbox; whiteboards keep last-write-wins by arrival.
  No conflict-resolution guarantees are weakened. See ADR 0006 for the
  validated mechanism.
- Lifecycle: initial acceptance bulk-replicates the project; remove/leave/
  transfer/delete fan out tombstones; restore strips other-owned replicated
  rows and re-replicates from the authoritative workspace.
- Offline edits made before revocation can never bypass server-side
  permission checks: routed pushes are permission-rejected.

## 5. Security requirements

- The backend enforces project membership and permissions authoritatively;
  desktop UI gating is cosmetic only.
- Users cannot access projects they are not members of, nor another user's
  private workspace data; removed collaborators lose access; invitations
  cannot be abused (email-matched, expiring, single-use, server-validated);
  notifications cannot leak information about inaccessible projects; every
  endpoint consistently enforces permissions and entitlement.
- Server never trusts client-supplied user/project identifiers for
  authorisation; all input validated via zod.

## 6. Acceptance criteria (summary)

- Two premium accounts can share a project end-to-end: invite by email →
  acceptance → both users see and edit the same project, offline included →
  changes converge; concurrent edits produce resolvable conflicts per the
  existing model; whiteboards converge LWW.
- Permission matrix enforced server-side per §2.1; UI gating matches.
- Revocation removes access and the local replica; unsynced edits are exported
  per ADR 0007, never silently discarded.
- Notification centre delivers deduplicated events with click-through;
  SSE-triggered sync reflects remote changes within seconds; missed events
  recover via cursors and polling.
- Offline workspace regression suite passes: creation/use without account,
  existing behaviour, backup/restore, no collaboration API calls, no exposure
  of offline data.
- Existing single-user online flows unchanged; old clients interoperate (ADR
  0007 rollout).
