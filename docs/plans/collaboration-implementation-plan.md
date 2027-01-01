# Collaboration — Implementation Plan

## Increments (TDD; each independently verifiable and shippable)

1. **Comments v2 schema + server identity** (both repos) — `comments` additive
   columns (`author_id`, `parent_id`, `deleted`, `whiteboard_id`, `note_id`),
   SQLite migration; `commentDataSchema` extension; server-side author
   stamping from session + author-scoped edit/delete enforcement at routing.
   Tests: author spoofing rejected; legacy comments (`author_id = null`)
   untouched; contract doc update per the coordinated procedure.
2. **Threading + edit/delete UI** (task detail sheet), author-only ownership.
   Tests: parent/reply invariants; soft-delete placeholder; cross-entity reply
   rejection.
3. **Whiteboard + note comments** — Excalidraw sidebar + pinned markers;
   BlockNote spike (built-in comments vs consistent custom panel). Tests:
   CRUD + sync round-trip per content type.
4. **Membership & invitations** (server) — `project_memberships`,
   `project_invites`, `notifications`, `audit_events` tables; REST endpoints
   (invite/resend/cancel, member list/role/remove/leave, transfer,
   `GET /v1/invites`, accept/decline); account-deletion block; audit.
   Tests: role escalation attempts; expiry/cancel/duplicate invites;
   exactly-one-owner invariant; transfer atomicity.
5. **Sync routing — hub-and-spoke** (server) — provenance columns, base
   translation, fan-out, tombstones, permission enforcement, restore
   interaction, structured `access_revoked` rejections. Tests: the validation
   matrix below.
6. **Desktop sync integration** — membership-aware reads in premium scope,
   owner identity on shared project rows, shared badge, invite/membership UI
   (loopback proxy using `MASAR_SYNC_TOKEN`, per the image-proxy pattern),
   revocation flow (export + purge), graceful rejected-push handling. Tests:
   offline gating; local-workspace non-regression.
7. **Notifications** — server generation + dedupe + `GET /v1/notifications`;
   centre UI, unread badge, mark-read, click-through. Tests: retry dedupe,
   scoping, revocation.
8. **SSE** — `GET /v1/events`; main-process client, debounced sync trigger,
   reconnect/wake/auth-expiry handling, preload forwarding. Tests: missed-event
   recovery via cursors; auth expiry; no cross-user leakage.
9. **E2E + security review + docs** — Playwright two-account flows; security
   review (§5 of the spec); offline regression suite (release gate);
   `sync-protocol.md`, GLOSSARY and architecture doc updates.

## Validation test matrix (hub-and-spoke)

Server (`masar-api` integration tests, Postgres container as in CI), asserting
exact revisions, conflict placements and fan-out states:

1. Replica creation on acceptance (correct provenance, B-space revisions).
2. Sequential routed edits; ack keeps `sync_entity_revisions` consistent.
3. Concurrent edits (B vs C): first wins; second gets a conflict in their
   inbox (A-space `server_revision`); both resolution paths, including the
   dual-space base case.
4. Same-device ordering across routing (stale snapshot never regresses).
5. Retry/idempotency across routing (replay; ack-loss re-push ignored by
   payload hash).
6. Extended offline periods (mixed accept/conflict; pull converges;
   whiteboards LWW).
7. Revocation during offline editing (push permission-rejected, never routed;
   A's data unchanged; tombstone fan-out).
8. Ownership transfer mid-flight (rows re-homed A→C; concurrent push lands
   pre-transfer or conflicts cleanly; exactly one owner).
9. Restore (owner restore re-replicates; member restore strips other-owned
   rows and re-replicates authoritative rows; authoritative data never
   destroyed).
10. Permission matrix (viewer content-push rejected / viewer comment accepted;
    editor, viewer and owner deleting another's comment rejected; owner editing
    another's comment rejected; editor mutating the project entity rejected;
    cross-project parent rejected).
11. Concurrency/deadlock (simultaneous member pushes complete under sorted
    lock ordering).
12. Regression: the entire existing causal-resolution suite passes unchanged.

Desktop (`tests/sync-e2e.test.ts` + unit): replicated rows with provenance;
dual-space base capture after resolve-cloud; revoked-project tombstone purge;
membership-gated reads in premium scope; local-workspace non-regression.

## Risks, dependencies, alternatives

- **Risks**: routing/replication correctness (mitigated by the matrix);
  restore interaction complexity; Render free-tier SSE connection limits
  (polling fallback); BlockNote comment integration unknown (spike in
  increment 3); dual-space revision invariant needs careful documentation
  (ADR 0006).
- **Dependencies**: coordinated deployment (API first); Resend for invitation
  emails (existing); wire-contract change procedure for comment fields.
- **Alternatives considered**: project-scoped revisions (invasive
  rearchitecture of cursors/restore/conflicts — rejected); independent copies
  with arrival-order merge (weakens conflict guarantees — rejected);
  notifications as sync entities (wire-contract expansion for online-only data
  — rejected in favour of REST + polling).

## Skills

Clarification/spec/plan: grilling, spec-driven-development,
planning-and-task-breakdown. Implementation: test-driven-development,
incremental-implementation, masar-database-migrations, masar-sync-development,
masar-electron-development, frontend-ui-engineering. Review:
code-review-and-quality.
