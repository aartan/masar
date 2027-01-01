# 0007 — Collaboration: lifecycle policies, notifications and rollout

- **Status:** accepted
- **Date:** 2026-12-28

## Context

Multi-user collaboration introduces lifecycle states the single-owner model
never had: membership revocation, voluntary leave, ownership transfer, owner
account deletion, and notification delivery across devices. Each needs a
defined policy, and both repositories must deploy compatibly.

## Decision

### Revocation and local data-retention policy

Server (transactional with the removal request):

- membership row deleted; all replicated rows for that project tombstoned in
  the removed member's workspace; routing rejects the member's pushes with a
  structured per-change rejection (`access_revoked` + projectId) so mixed
  batches still sync private entities; SSE stops emitting that project's
  events; a "removed" notification is generated first.

Desktop (on learning of removal via tombstones pull or membership refresh):

- write access cut immediately (UI + local API gating); project disappears
  from the workspace;
- unsynchronised edits are **never silently discarded**: pending outbox rows
  for that project are exported to a local file
  (`removed-projects/<name>-<timestamp>.masar-removed.json`, reusing the
  `masar-backup` v1 envelope) and the user is notified;
- the project rows are then deleted per the tombstones; the export file is
  kept until the user deletes it (same policy as manual backups);
- recovery is an explicit user action: restore the export into their own
  private project via existing restore machinery — never automatic, so shared
  projects never accidentally become independently owned copies.

Offline at revocation: during the offline gap the member retains the cached
local replica (inherent to local-first; no cloud access exists meanwhile —
routing is already closed). At reconnect the flow above runs. Role changes and
subscription lapses cause no data change; lapse stops sync per existing
entitlement behaviour (membership retained).

### Ownership and deletion invariants

- Ownership transfer is immediate, owner-initiated, to an accepted member with
  an active subscription; previous owner becomes Editor; atomic; audited;
  participants notified. Exactly one valid owner at all times.
- Account deletion is blocked while the account owns shared projects; the user
  must transfer or delete them first. No automatic transfer, no cascading.

### Notifications

- Server-persisted, per-recipient rows with a unique `dedupe_key` (idempotent
  generation across retries/replays); retrieved over REST (`GET
/v1/notifications`) rather than as sync entities — notifications are
  inherently online-originated data, and this avoids expanding the sync entity
  wire contract for them.
- Read and dismissed state is cloud-persisted per account and restored on a
  fresh installation. The desktop keeps only a monotonic local overlay and a
  durable pending queue; the premium API owns authoritative set-once state
  (amending the initial device-local decision; see `masar-api`
  `docs/decisions/0007-notification-state.md`).
- Mention notifications are deferred; the model (actor + target + type) leaves
  room for them without redesign.

### Real-time delivery

- Authenticated per-user SSE (`GET /v1/events`) publishing lightweight
  `{type, projectId?, notificationCount?}` events only — no data payloads, no
  information about inaccessible projects; in-memory subscriber map
  (single-instance deployment); heartbeat ~25 s.
- The Electron main process owns the connection (Node `fetch` streaming — no
  new dependency), reconnects with backoff on interruption/sleep/wake/network/
  auth expiry, triggers debounced incremental sync on events, forwards
  notification updates over the preload bridge.
- Recovery of missed events: existing incremental cursors + the unchanged 60 s
  polling fallback. No replay store, no Redis, no WebSockets.

### Deployment and rollout

- **API first, then desktop.** All wire-facing changes are additive: server
  changes are inert for old clients (no memberships → routing dormant; comment
  identity only affects new pushes; added jsonb fields are ignored by old
  desktops on apply).
- **Feature gating**: the desktop checks `GET /v1/capabilities` and enables
  collaboration UI only against a supporting server; UI also gates on
  membership existence, so a fresh single-user account behaves exactly as
  today.
- **Migrations**: additive Knex migrations only (never modifying released
  migrations); desktop SQLite comment columns are nullable additions — old
  databases open unchanged.
- **Rollback**: desktop rollback removes collaboration UI while server-side
  enforcement still protects data; server rollback leaves membership tables
  dormant and desktops disable collaboration via the capability flag. No
  destructive rollback path exists.
- **Offline workspaces**: every new code path is inert without premium mirror
  scope (`MASAR_SYNC_SCOPE`); no collaboration table, route or call is
  exercised by offline workflows. Regression suite is a release gate.

## Consequences

- The desktop gains a bounded, user-visible data-retention behaviour on
  revocation (export file + notification) instead of silent deletion.
- Rollout coordination is a hard dependency between the two repos; the
  wire-contract change procedure (`docs/api-contracts/sync-protocol.md`)
  applies to the comment field additions.
- SSE adds long-lived connections on Render's free tier; connection limits
  must be monitored, with polling as the designed degradation path.
