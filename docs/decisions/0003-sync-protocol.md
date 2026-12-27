# 0003 — Sync protocol: outbox, monotonic revisions, causal resolution

- **Status:** accepted
- **Date:** 2026-12-27

## Context

Multiple devices must converge on one cloud workspace without a central
locking mechanism, and sync must survive network loss and ambiguous retries.

## Decision

- Local mutations are captured by SQLite triggers into the `sync_changes`
  outbox; triggers suppress themselves while remote changes are applied.
- Outbox rows capture `base_revision` and `client_sequence` at insert and
  never recompute them at push time.
- The desktop pushes outbox batches with an `Idempotency-Key` and a device id.
- The sync API assigns each accepted change a monotonic revision and resolves
  changes causally: a matching base revision, a same-device higher sequence,
  or a brand-new entity applies; an identical retry is ignored; a stale base
  from another device is recorded as a conflict with its payload. Client
  clocks are never compared — accepted changes are stamped with the server's
  own clock. Whiteboard snapshots converge last-write-wins by arrival order
  across devices.
- The mirror pulls changes after its cursor and applies them in dependency
  order; a pulled change older than a newer unsynced local row keeps the local
  row and requeues it.
- Cursor and outbox updates happen in the same SQLite transaction as the
  applied remote batch, so a crash cannot lose or duplicate changes.
- Duplicate pushes replay the server's stored response (payload hash /
  `Idempotency-Key`), so interrupted network calls can be retried safely.

## Consequences

- Data integrity is prioritised over immediate convergence; conflicts surface
  in the UI and are resolved per entity as `cloud` or `local`.
- `task_label` relationship rows have no timestamp, so remote relationship
  changes win during pull (documented limitation).
- Clock skew cannot decide a conflict; ordering comes from the server's
  monotonic revisions. Legacy pre-causality data (`base_revision = -1`)
  resolves by arrival order.

## Amended

An earlier version of this ADR described per-entity last-write-wins on client
`updated_at` timestamps. That text was corrected to match the implemented and
contracted protocol: causal resolution with server-owned time (see the
sibling `masar-api` repo, ADR 0002).
