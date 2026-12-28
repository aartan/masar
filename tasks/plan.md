# Implementation Plan: Initial Sync Experience on Sign-in

Source spec: spec/SPEC-initial-sync-experience.md (approved 2026-12-27)

## Overview

One flag through the existing status pipeline (engine → `masar:sync-status` IPC →
`useSyncStatus`), set by a pre-flight probe in the login flow, consumed by a new
full-screen overlay component, dismissed via one new IPC channel. No remote API,
schema, or dependency changes.

## Architecture Decisions

- **Pre-flight mechanism**: reuse the existing remote pull endpoint
  (`GET /v1/sync/changes?since=0&limit=1`, `workspaceRevision > 0` ⇒ data exists).
  Rejected: a new endpoint in `masar-api` (out-of-repo change), gate-always-then-dismiss
  (rejected in clarification).
- **Gate trigger state**: `initialSync: boolean` on `SyncStatus`, owned by the
  `SyncEngine` and broadcast with every other field — the smallest change that fits the
  existing pipeline. Rejected: separate IPC state store (new abstraction).
- **Fresh-mirror detection**: mirror DB file absence in the login handler
  (`syncDirectory()` + `syncMirrorFileName()`). Rejected: DB query from main (fragile —
  the Drizzle singleton follows the active server env).
- **Dismissal**: new validated IPC `masar:dismiss-initial-sync` → engine clears the
  flag, so the gate can never reappear (including after window reloads). Rejected:
  renderer-local state only (gate resurrects on reload mid-cycle).
- **Gate placement**: overlay rendered beside `AppShell` in `App.tsx`; the app stays
  mounted underneath so `useOnSyncComplete` subscriptions stay live and data appears
  without a refetch gap. Rejected: replacing children (kills subscriptions).

## Task List

### Phase 1: Status model & engine lifecycle

- [x] Task 1: `initialSync` on `SyncStatus` + engine lifecycle (`setInitialSync`,
      `dismissInitialSync`; clear on idle/subscription_required completion, keep on
      error, reset via `disconnect`/`INITIAL_STATUS`) — TDD in `tests/sync-e2e.test.ts`.
- [x] Task 2: Pre-flight in login/register handlers — pure `probeRemoteData` helper
      (TDD), mirror-file check, probe, 402/network handling; flag set after
      `adoptSession`; update hardcoded `getSyncStatus()` object in `main.ts`.

### Checkpoint: Foundation

- [x] Engine + handler tests green; typecheck passes.

### Phase 2: IPC & bridge

- [x] Task 3: `masar:dismiss-initial-sync` handler → `engine.dismissInitialSync()`;
      preload `dismissInitialSync()`; `MasarDesktopBridge` typing; e2e mock update.

### Phase 3: Renderer gate

- [x] Task 4: `InitialSyncGate` overlay (syncing/error variants, delayed escape hatch
      ~10s, dismiss/retry) mounted in `App.tsx`; jsdom tests first
      (`tests/initial-sync-gate.test.tsx`).

### Checkpoint: Core

- [x] Component tests green; gate verified end-to-end in the browser (e2e mock — a
      live premium backend is not available in this environment).

### Phase 4: E2E & verification

- [x] Task 5: `e2e/initial-sync.spec.ts` — gate appears/lifts; dismissal; error →
      retry/continue.
- [x] Task 6: Full verification — `npm run verify`, `npm run test:e2e`, regression
      check on existing auth/sync tests, code-review pass, spec status update.

### Checkpoint: Complete

- [x] All acceptance criteria met; ready for review.

## Risks and Mitigations

| Risk                                                   | Impact | Mitigation                                                                                                                      |
| ------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Renderer boots before the flag is set                  | High   | Flag set in main before the window reload; `ready-to-show` already broadcasts the current status                                |
| `useOnSyncComplete` misses completion after dismissal  | Med    | App stays mounted under the overlay, so subscriptions are live from boot; phase stays `syncing` until idle                      |
| 401 mid-initial-sync leaves the gate stuck             | Med    | Existing `handleSessionExpired` → `disconnect()` resets status (flag cleared) and reloads the local workspace; covered by tests |
| Literal `SyncStatus` constructions miss the new field  | Med    | TS strict catches all — `INITIAL_STATUS`, `main.ts` hardcoded object, e2e mock (enumerated in Task 1)                           |
| Escape-hatch timer makes jsdom/e2e tests slow or flaky | Low    | Fake timers in jsdom; Playwright clock fast-forward in e2e                                                                      |

## Open Questions

None.
