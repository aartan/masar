# CONSTRAINTS.md

Verified architectural constraints for Masar. Each constraint lists how it is
enforced today. Where enforcement is "agent instruction", the skill or doc that
carries it is named. When adding a constraint, prefer an automated check over an
instruction; update this file when the mechanism changes.

## Architecture

| Constraint                                                                                                                                          | Why                                                                          | Enforced by                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The renderer never accesses SQLite or Node APIs directly; it uses the loopback API (`src/lib/client-api.ts`) or the preload bridge                  | Local-first design; the API is the only writer to the DB; Electron isolation | Agent instruction (`AGENTS.md`, `masar-electron-development`); browser context has no DB/Node bindings by construction |
| API route handlers stay thin: zod validation + delegation to `src/lib/server/*`                                                                     | Business logic stays testable outside HTTP                                   | Agent instruction (`AGENTS.md`); pattern in existing routes                                                            |
| Data access goes through `getDb()` from `@/db`                                                                                                      | One Drizzle instance per process, correct migrations                         | Agent instruction (`AGENTS.md`)                                                                                        |
| Electron APIs are exposed only through `contextBridge` (`window.masarDesktop`); `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` | Renderer compromise must not grant Node/Electron powers                      | Code (`desktop/src/main.ts` BrowserWindow options); agent instruction (`masar-electron-development`)                   |
| Desktop is CommonJS and bundled by esbuild; `desktop/scripts/*.js` stay CJS                                                                         | electron-builder `require()`s those hooks; ESM would break packaging         | Build (`npm run desktop:compile`); ESLint config exception documents it                                                |

## Data integrity

| Constraint                                                                                 | Why                                                                                | Enforced by                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Released migrations are never modified; new migrations are additive                        | Existing user databases must upgrade in place                                      | Agent instruction (`masar-database-migrations`, ADR 0005); precedent `0014` legacy handling in `src/db/migrate.ts`; tests `tests/migration*.test.ts` |
| Sync cursor and outbox update in the same transaction as applied remote batches            | A crash must not lose or duplicate changes                                         | Code (`/api/sync/apply`); tests `tests/sync-local.test.ts`, `tests/sync-routes.test.ts`; agent instruction (`masar-sync-development`)                |
| Outbox rows' `base_revision`/`client_sequence` are captured at insert and never rewritten  | Revision causality for push/pull                                                   | Code (`src/sync/outbox.ts`); tests `tests/sync-e2e.test.ts`; agent instruction (`masar-sync-development`)                                            |
| Sync writes cannot cross workspace boundaries (`MASAR_SYNC_SCOPE`, per-account mirror DBs) | Premium sync must never touch the free local workspace or another account's mirror | Code (`src/server/routes/sync.ts` scope check); tests `tests/sync-routes.test.ts`, `tests/desktop-local-data.test.ts`                                |
| Backups preserve ids, relationships, and timestamps; restore replaces, never merges        | Restored workspace must be an exact copy                                           | Code (`src/backup/`); tests `tests/backup-*.test.ts`, `tests/premium-restore.test.ts`; e2e `e2e/backup.spec.ts`                                      |

## Local-first

| Constraint                                                                               | Why                                                  | Enforced by                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------- |
| Core functionality (projects, tasks, notes, whiteboards, calendar) works with no network | Product promise; local workspace is free and offline | Design (renderer only calls the loopback API); e2e suite runs fully offline      |
| Sync failure never corrupts or blocks local use; pending changes stay queued             | Data safety above sync progress                      | Code (sync engine retries, outbox persistence); tests `tests/sync-local.test.ts` |

## Quality

| Constraint                                                | Why                                        | Enforced by                                                           |
| --------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------- |
| Type checking passes (`npm run typecheck`)                | Strict TS incl. `noUncheckedIndexedAccess` | Husky pre-commit; CI (`quality` job)                                  |
| Lint and formatting pass (`npm run lint`, `format:check`) | Consistent style, no suppressions          | Husky pre-commit (lint-staged); CI (`quality` job)                    |
| Existing unit and e2e tests stay green                    | Regressions                                | Husky pre-commit (unit); CI (`unit-tests`, `e2e-tests` jobs)          |
| New logic ships with tests (TDD)                          | Behaviour is provable                      | Agent instruction (`test-driven-development` skill); no coverage gate |

## Security

| Constraint                                                                     | Why                              | Enforced by                                                                                                    |
| ------------------------------------------------------------------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Premium tokens stay in Electron main, encrypted with `safeStorage` (mode 0600) | Renderer never sees credentials  | Code (`desktop/src/premium/token-store.ts`); agent instruction (`masar-electron-development`)                  |
| Every IPC handler and API route validates input (`unknown` → zod)              | Untrusted renderer/network input | Code (handlers use zod/`parseJsonBody`); tests `tests/validation.test.ts`, `tests/premium-credentials.test.ts` |
| Credentials, tokens, and auth headers are never logged                         | Log leakage                      | Agent instruction (`AGENTS.md`, `masar-electron-development`); `user-facing-error.ts` pattern                  |
