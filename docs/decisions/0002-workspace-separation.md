# 0002 — Workspace separation: one database per workspace

- **Status:** accepted
- **Date:** 2026-12-27

## Context

Local and premium workspaces must never mix: sync must be unable to read or
write the free local workspace, and two premium accounts on one device must not
share data.

## Decision

- The free local workspace lives in its own SQLite database (`masar.db` in the
  Electron user-data directory; `data/app.db` in development). Sync never
  touches it.
- Every premium account gets its own mirror database at `sync/<user-id>.db`.
- The Electron main process restarts the loopback API against the matching
  database on sign-in, sign-out, and session expiry, then reloads the renderer.
- `MASAR_SYNC_SCOPE` binds an API process to one premium account; the local
  sync routes refuse to mutate any database without a matching scope.
- Local data enters the cloud only through the explicit "Import local
  workspace" action. Signing in never uploads local data by itself.

## Consequences

- Even a race between a request and a workspace switch cannot write into the
  wrong database.
- One API process per workspace keeps the scope check simple and auditable.
