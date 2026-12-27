---
name: masar-database-migrations
description: Masar's Drizzle/SQLite schema and migration workflow. Use when adding or changing database tables, columns, or indexes, running drizzle-kit generate, editing drizzle/ migrations, touching src/db/schema.ts, or writing tests that exercise migrations. Follow this skill before any schema change so existing user databases stay safe.
---

# Masar Database & Migrations

SQLite (libSQL, `turso` dialect) is the local source of truth. Schema lives in
`src/db/schema.ts`; generated migrations live in `drizzle/` (`0000_…` – `0017_…`)
with snapshots in `drizzle/meta/`. See `AGENTS.md` for global rules and
`docs/decisions/` for rationale.

## Conventions

- **Timestamps are Unix epoch milliseconds** (`integer` + `mode: "timestamp_ms"`),
  defaulting to `sql\`(unixepoch() * 1000)\`` — never strings, never seconds.
- `created_at` / `updated_at` helpers are already defined in `schema.ts`; reuse them.
- IDs are text UUIDs set by the application, not auto-increment columns.
- Table/column names are snake_case; Drizzle fields are camelCase.
- Triggers live in SQL migrations (e.g. the `sync_changes` outbox triggers from
  `0003_stormy_robin_chapel.sql`); Drizzle cannot generate them.

## Workflow

1. Edit `src/db/schema.ts`.
2. `npm run db:generate` — Drizzle diffs the schema against `drizzle/meta`
   snapshots and writes the next `drizzle/NNNN_name.sql`. Review the generated
   SQL before committing.
3. Apply locally with `npm run db:migrate` (runs `scripts/migrate.ts` →
   `migrateDatabase` in `src/db/migrate.ts`).
4. Commit both the SQL migration and the updated `drizzle/meta/` snapshots.
   Never hand-edit snapshots.

## Safety rules — existing user databases

- **Never modify an already-released migration.** Masar ships to existing
  installations; edits break users whose DBs already applied the file. If a
  released migration is wrong, write a new corrective migration.
- **Never assume a fresh database.** Precedent: `0014_sync_change_base_revision`
  had to handle DBs that had applied an earlier, replaced `0004_daily_shen` —
  see `adoptLegacyBaseRevision` in `src/db/migrate.ts`. If you touch columns
  involved in legacy data, check `migrate.ts` for existing legacy handling.
- SQLite has no `ADD COLUMN IF NOT EXISTS` / `DROP COLUMN IF EXISTS`; write
  idempotent guards (schema queries + conditional SQL) where re-runs are possible.
- `sync_changes` outbox triggers rewrite their references when a column is
  renamed — `ALTER TABLE … RENAME COLUMN` keeps old triggers working against the
  old name. Prefer `add column (nullable) → backfill → enforce` over destructive
  renames; if you must rename, check the triggers and `migrateDatabase` logic.
- Data preservation: prefer additive changes; backfill `updated_at` from
  `created_at` when adding it (as `0003` did).

## Verification

- Unit/integration: use `createTestDatabase()` from `tests/helpers/test-db.ts` —
  a throwaway temp DB with all migrations applied. Never run migrations against
  `./data/app.db` in tests.
- Migration safety tests belong in `tests/migration.test.ts` /
  `tests/migration-legacy-base-revision.test.ts` style: apply up to migration N,
  insert legacy-shaped rows, apply the rest, assert data survived.
- Run: `npx vitest run tests/migration.test.ts`, then `npm run db:migrate`
  against a scratch `DATABASE_URL` to prove the real runner works.
- Typecheck (`npm run typecheck`) and lint must pass; `getDb()` consumers across
  `src/lib/server/` compile against the new schema.
