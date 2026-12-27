# 0005 — Migration strategy: additive and legacy-aware

- **Status:** accepted
- **Date:** 2026-12-27

## Context

Masar ships to existing installations with live databases, including databases
that applied early migrations that were later replaced.

## Decision

- Migrations are Drizzle-generated SQL files in `drizzle/`, applied by
  `src/db/migrate.ts`; released migrations are never edited.
- Changes are additive where possible (add column, backfill, enforce).
- The migration runner handles known legacy divergence explicitly rather than
  assuming a fresh schema: `adoptLegacyBaseRevision` renames the legacy
  `sync_changes.base_revision` column before Drizzle runs `0014`.
- Timestamps are stored as Unix epoch milliseconds for consistent behaviour
  across local SQLite and remote libSQL/Turso.

## Consequences

- Existing user databases upgrade in place without data loss.
- Migration files accumulate legacy-handling code that must be preserved and
  understood before touching those columns.
