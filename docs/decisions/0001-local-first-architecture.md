# 0001 — Local-first architecture

- **Status:** accepted
- **Date:** 2026-12-27

## Context

Masar was originally a hosted Next.js app with an Electron fork. The hosted
deployment and the sync-in-a-browser model were retired (`docs/architecture.md`).

## Decision

Masar is a local-first desktop application:

- SQLite is the primary datastore and source of truth; all core functionality
  works without a network connection.
- The renderer is a Vite SPA that talks only to a loopback Hono API on
  `127.0.0.1`, which owns the database.
- Premium cloud sync is optional, implemented in a separate service
  (`masar-api`), and never a dependency of local use.

## Consequences

- Free local workspaces work fully offline; premium accounts get a synced
  mirror without weakening the offline path.
- Every data mutation must pass through the local API so SQLite triggers can
  capture sync outbox entries.
- The desktop must manage two database scopes (local vs. per-account mirror)
  and keep them strictly separated (see 0002).
