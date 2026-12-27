# 0003 — Sync protocol: outbox, monotonic revisions, LWW

- **Status:** accepted
- **Date:** 2026-12-27

## Context

Multiple devices must converge on one cloud workspace without a central
locking mechanism, and sync must survive network loss and ambiguous retries.

## Decision

- Local mutations are captured by SQLite triggers into the `sync_changes`
  outbox; triggers suppress themselves while remote changes are applied.
- The desktop pushes outbox batches with an `Idempotency-Key` and a device id.
- The sync API assigns each accepted change a monotonic revision and applies
  per-entity last-write-wins on `updated_at`; the server wins exact ties and
  records rejected changes as conflicts.
- The mirror pulls changes after its cursor and applies them in dependency
  order; a pulled change older than a newer unsynced local row keeps the local
  row and requeues it.
- Cursor and outbox updates happen in the same SQLite transaction as the
  applied remote batch, so a crash cannot lose or duplicate changes.
- Duplicate pushes are ignored by timestamp/data equality (idempotency
  replay), so interrupted network calls can be retried safely.

## Consequences

- Data integrity is prioritised over immediate convergence; conflicts surface
  in the UI and are resolved per entity as `cloud` or `local`.
- `task_label` relationship rows have no timestamp, so remote relationship
  changes win during pull (documented limitation).
- Per-entity LWW relies on client clocks; clock skew can favour the wrong side.
