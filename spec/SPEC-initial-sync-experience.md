# Spec: Initial Sync Experience on Sign-in — V1

Status: implemented (approved 2026-12-27)

## Objective

When a user signs in on a device that has no local copy of their workspace, Masar
shows a clear full-screen syncing state until the initial sync completes — instead of
the current confusing sequence (app flashes empty, sync appears to stop, data suddenly
appears). Accounts with nothing to sync skip the gate entirely; failures offer retry
and continue; dismissal transitions cleanly into normal background sync.

## Decisions (from clarification)

1. **Full-screen syncing state** gates the app on first sign-in when the account has
   (or may have) remote data.
2. **Pre-flight check** after authentication decides whether a gate is needed; accounts
   with no remote data never see it.
3. **Simple syncing screen**: indeterminate spinner + "Syncing your workspace…" + a
   delayed "Start using Masar now" escape hatch (appears after ~10s). No progress
   counts, no reassurance message (V1).
4. **Failure state**: error panel with **Retry** (re-runs the sync cycle) and
   **Continue anyway** (enters the app; sync failure never blocks local use).
5. **Gate only when the device has no local data**: re-sign-in with an existing mirror
   opens the app immediately; background sync catches up.
6. **No sign-in confirmation toast**: the gate and the sidebar account menu suffice.

## Assumptions (verified against the codebase)

- Sign-in flows through Electron IPC (`masar:premium-login`) → main process → remote
  API. The sign-in page is destroyed by the workspace-switch reload in the packaged app.
- On sign-in the app switches to a fresh per-account mirror DB (`sync/<user-id>.db`)
  and reloads the window; the first sync cycle runs in the main process while the
  renderer boots — the root cause of the confusing behaviour.
- The remote API (`masar-api`, sibling repo) already supports the pre-flight check:
  `GET /v1/sync/changes?since=0&limit=1` returns `workspaceRevision` (0 = the account
  has never synced anything). **No remote changes needed.**
- Sync state already reaches the renderer (`SyncStatus` via `masar:sync-status` +
  `useSyncStatus()`); pages/workspace already refetch on `syncing → idle`
  (`useOnSyncComplete`), so data appears without manual refresh once a cycle completes.

## Behaviour

- `SyncStatus` gains `initialSync: boolean` (default `false`). It is engine-owned,
  broadcast with every other status field, and reset by `disconnect()` — which is
  already called on adopt/expire/sign-out/account-delete/session-expiry, giving
  account scoping (each account also has its own mirror DB; the window reloads against
  it, so stale state can never leak across accounts).
- Login/register handlers (main process): after successful auth, if the account's
  mirror DB file does not exist (fresh device), probe
  `GET /v1/sync/changes?since=0&limit=1`:
  - `workspaceRevision > 0` → `initialSync = true`
  - `workspaceRevision === 0` → `false` (nothing to sync)
  - `402` (not entitled) → `false` (existing "Subscription required" sidebar state)
  - network failure → `true` (data may exist; the cycle's error surfaces in the gate)
    The flag is set after `adoptSession` (whose `disconnect()` resets status), before the
    login sync cycle starts and before the window reload completes.
- Engine lifecycle clears the flag when a cycle completes (`idle` or
  `subscription_required`); a failed cycle keeps it (the gate shows the error panel).
  A new `dismissInitialSync()` clears it on demand.
  - **Completion is proven, not assumed** (fix for "gate lifts before data is
    visible"): a cycle only clears the flag when the pull reached the server's tip
    (`hasMore === false` on the final page). A cycle cut off by the page cap (or
    restarted by a cursor reset) holds `{phase: "syncing", initialSync: true}` so the
    gate persists across the subsequent cycles that finish the download. Dismissing
    during that between-cycle lull settles the phase to `idle`.
- Renderer: `InitialSyncGate` overlays the app (shell stays mounted underneath so all
  refresh subscriptions stay live) while `initialSync && phase ∈ {syncing, idle, error}`.
  - Syncing: `Loader2` spinner, "Syncing your workspace…"; after ~10s a "Start using
    Masar now" button appears.
  - Error: the `lastError` message, **Retry** (`syncNow()`), **Continue anyway**.
  - Both dismissal actions call `window.masarDesktop.dismissInitialSync()` (new
    validated IPC → engine clears the flag), so the gate can never reappear — including
    after window reloads — while any in-flight cycle continues in the background.

## Edge cases

- Sign-in completes and the sync finishes before the renderer boots → flag already
  false, data present, no gate.
- 401 mid-initial-sync → existing `handleSessionExpired` → `disconnect()` → flag
  cleared and the window switches back to the local workspace.
- Offline immediately after auth → probe failure → gate shows the error panel with
  retry/continue.
- Account deletion/sign-out during the gate is impossible via UI (gate covers the app).
- Crash/close mid-initial-sync → next start shows partial data and the background
  sync completes it (no persisted flag in V1).
- The workspace-switch reload destroys the old renderer mid-cycle, losing the
  `syncing` broadcast: `useOnSyncComplete` seeds its previous phase from the
  `getSyncStatus()` snapshot so the completion is still detected and the workspace
  refreshes the moment the gate lifts (no reliance on a later background cycle).

## Success criteria

- [ ] New-device sign-in with existing data → gate appears immediately after the
      window reloads, stays until data is present, then the app shows the workspace
      with no empty flash.
- [ ] Fresh account sign-in → no syncing screen ever appears.
- [ ] Sync failure after auth → error panel with Retry + Continue anyway; Retry
      recovers when connectivity returns; Continue anyway never blocks.
- [ ] Dismissal during syncing → app usable immediately, sync continues in background,
      data appears on completion without manual refresh; gate never reappears,
      including after window reload.
- [ ] Re-sign-in with existing mirror → data visible immediately, no gate.
- [ ] Sign-out → sign-in as a different account → no stale gate/flag; correct data for
      the new account.
- [ ] Entitlement lapse (402) → no gate; existing subscription_required sidebar state.
- [ ] Local-workspace users (never signed in) unaffected.
- [ ] Existing suites + new tests pass; `npm run verify` green.

## Out of scope (deferred)

Progress bars/counts (indeterminate chosen — the protocol can't know totals up
front), persisting initial-sync state across app restarts, a sign-in confirmation
toast, deduplicating the redundant startup/login sync triggers (already coalesced,
harmless), and a dedicated remote "has data" endpoint in `masar-api`.
