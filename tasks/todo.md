# Tasks: Initial Sync Experience on Sign-in

Source spec: spec/SPEC-initial-sync-experience.md

- [x] Task 1: `initialSync` on `SyncStatus` + engine lifecycle (TDD)
  - Acceptance: `SyncStatus.initialSync` defaults to `false` (`INITIAL_STATUS` and the
    hardcoded `getSyncStatus()` object in `main.ts`); `setInitialSync(true)` broadcasts
    via `onStatus`; a successful cycle clears it on `idle`; `subscription_required`
    clears it; a failed cycle keeps it on `error`; `dismissInitialSync()` clears it;
    `disconnect()` resets it
  - Verify: `npx vitest run tests/sync-e2e.test.ts`
  - Files: `src/lib/premium-types.ts`, `desktop/src/premium/sync-engine.ts`,
    `tests/sync-e2e.test.ts`

- [x] Task 2: Pre-flight in login/register handlers
  - Acceptance: `probeRemoteData(client)` (pure probe, TDD) returns true when
    `workspaceRevision > 0`, false for revision 0 and for 402 (cannot sync), true for
    any other probe failure (inconclusive → gate); login and register handlers probe
    `pullChanges(0, 1)` only when the mirror file is absent, set the flag after
    `adoptSession`, and always kick `syncNow`
  - Verify: `npx vitest run tests/premium-initial-sync.test.ts` + typecheck
  - Files: `desktop/src/premium/initial-sync.ts`, `desktop/src/main.ts`,
    `tests/premium-initial-sync.test.ts`

## Checkpoint: After Tasks 1-2

- [x] Engine + handler tests green; `npm run typecheck` passes

- [x] Task 3: `masar:dismiss-initial-sync` IPC + bridge
  - Acceptance: main handler delegates to `syncEngine.dismissInitialSync()`; preload
    exposes `dismissInitialSync()`; `MasarDesktopBridge` gains the method; the e2e
    `installDesktopBridge` mock includes it and `initialSync` in emitted statuses
  - Verify: `npm run typecheck` + `npx vitest run tests/preload-bridge-contract.test.ts`
  - Files: `desktop/src/main.ts`, `desktop/src/preload.ts`,
    `src/lib/desktop-bridge.ts`, `e2e/helpers.ts`

- [x] Task 4: `InitialSyncGate` overlay
  - Acceptance: renders nothing unless `initialSync && phase ∈ {syncing, error}`;
    syncing variant shows spinner + "Syncing your workspace…" with the "Start using
    Masar now" escape appearing after ~10s; error variant shows `lastError` with Retry
    (`syncNow()`) and Continue anyway; both dismissals call `dismissInitialSync()` and
    hide the gate; accessible (`role="status"`/`aria-live`, `role="alert"` for error);
    mounted beside `AppShell` in `App.tsx`
  - Verify: `npx vitest run tests/initial-sync-gate.test.tsx`
  - Files: `src/components/layout/initial-sync-gate.tsx`, `src/App.tsx`,
    `tests/initial-sync-gate.test.tsx`

## Checkpoint: After Tasks 3-4

- [x] Component tests green; gate verified end-to-end in the browser (e2e mock —
      a live premium backend is not available in this environment)

- [x] Task 5: E2E
  - Acceptance: gate appears on boot with `initialSync: true`/syncing and lifts when
    idle arrives; dismissal hides it and it stays hidden after a reload; error state →
    Retry/Continue behave
  - Verify: `npm run build && npx playwright test e2e/initial-sync.spec.ts`
  - Files: `e2e/initial-sync.spec.ts` (+ `e2e/helpers.ts` if needed)

## Checkpoint: After Task 5

- [x] Sign-in/initial-sync flows verified end-to-end in the browser

- [x] Task 6: Full verification + review
  - Acceptance: `npm run verify` green; `npm run test:e2e` green (existing + new);
    code-review skill pass with findings addressed; spec status set to implemented
  - Verify: full suite + review
  - Files: `spec/SPEC-initial-sync-experience.md` (+ any review fixes)

## Checkpoint: Complete

- [x] All success criteria met; ready for review

## Follow-up fix: gate lifts before workspace data is visible (approved 2026-12-27)

- [x] Engine: `pullAll` reports `completed` (final page `hasMore === false`); a cycle
      that ends with the initial download still pending holds
      `{phase: "syncing", initialSync: true}` instead of emitting a completing idle;
      `dismissInitialSync()` settles a between-cycle lull to `idle`
  - Verify: `npx vitest run tests/sync-e2e.test.ts` (cut-off, resume, lull-dismiss)
- [x] Renderer: `useOnSyncComplete` seeds its previous phase from the
      `getSyncStatus()` snapshot so the reload-lost `syncing → idle` completion still
      refreshes the workspace; gate renders the syncing variant for
      `initialSync && phase ∈ {syncing, idle}`
  - Verify: `npx vitest run tests/use-sync-refresh.test.tsx tests/initial-sync-gate.test.tsx`
- [x] E2E regression: gate stays up across a preliminary idle and lifts only when the
      final cycle completes (`e2e/initial-sync.spec.ts`)
  - Verify: `npm run build && npx playwright test e2e/initial-sync.spec.ts`
- [x] Full verification: `npm run verify`, `npm run format:check`, `npm run test:e2e`
      (125/125), spec updated with the completion semantics
