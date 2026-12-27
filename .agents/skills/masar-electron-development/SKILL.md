---
name: masar-electron-development
description: Masar's Electron main/preload architecture. Use when changing desktop/ code — main process, preload bridge, IPC handlers, window lifecycle, token storage, packaging — or any renderer code that consumes window.masarDesktop. Follow this skill to keep the security boundaries and build pipeline intact.
---

# Masar Electron Development

Masar ships as an Electron desktop app. All desktop code lives in `desktop/`
(CommonJS, bundled with esbuild — it is **not** part of the Vite renderer build).
The renderer never talks to Electron directly; everything crosses the preload
bridge. Read `AGENTS.md` (Security Guidelines) and
`docs/decisions/0004-electron-security.md`.

## Process separation

- **Main** (`desktop/src/main.ts`): BrowserWindow lifecycle, app menu
  (`menu.ts`), premium session + sync engine (`premium/`), and the loopback
  Hono API (child process serving `src/server/entry.ts`). The main process
  restarts the loopback API when the active workspace DB changes (sign-in,
  sign-out, session expiry) and reloads the renderer.
- **Preload** (`desktop/src/preload.ts`): the only bridge. Exposes
  `window.masarDesktop` via `contextBridge.exposeInMainWorld`, invoking
  `ipcRenderer.invoke("masar:<channel>")`.
- **Renderer**: calls `window.masarDesktop` only — never `ipcRenderer`, never
  Node APIs. Always guard with `typeof window !== "undefined"` (the renderer
  also runs in the browser during `npm run dev:web` and Playwright e2e).

## Security invariants

- BrowserWindow must keep `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`. Do not relax these.
- Premium session tokens are stored by Electron main, encrypted with
  `safeStorage` (`premium/token-store.ts`, file mode 0600). The renderer never
  sees the token; `MASAR_ALLOW_PLAINTEXT_TOKEN=1` is a development-only
  fallback and must never be set in production.
- Every `ipcMain.handle("masar:…")` input must validate its arguments —
  handlers receive `unknown` and validate with zod or the parsing helpers in
  `src/lib/premium-credentials.ts`. Never trust renderer input.
- Don't log tokens, passwords, or auth headers (`user-facing-error.ts` exists
  to surface safe messages).

## Type contract

`src/lib/desktop-bridge.ts` defines the `MasarDesktopBridge` type shared by
preload, main, and renderer; `src/lib/premium-types.ts` defines the premium
types. `desktop/tsconfig.json` includes both so they stay in sync. Update
bridge types and preload in the same change.

## Build & run

- `npm run desktop:dev` — dev loop (main + renderer + local API).
- `npm run desktop:compile` — esbuild bundles `main.ts`, `preload.ts`,
  `src/server/entry.ts`, `migrate-entry.ts` into `desktop/dist/` (CJS).
- `npm run desktop:build:linux|mac|win` — full package via electron-builder.
- `desktop/scripts/*.js` are CommonJS because electron-builder `require()`s
  them (`after-pack.js`, `notarize.js`); keep them CJS (ESLint exception is
  configured for that dir).
- Packaging: `electron-builder.yml`; native libSQL binaries are prepared by
  `desktop:prepare` and copied into Resources by `after-pack.js` — don't
  restructure packaging without reading both.

## Verification

- Typecheck covers `desktop/` (`npm run typecheck`).
- E2E exercises the renderer against a mocked bridge
  (`e2e/helpers.ts` `installDesktopBridge`); unit tests for main-process
  behaviour go in `tests/` (see `tests/desktop-local-user.test.ts`,
  `tests/premium-credentials.test.ts`, `tests/restore-journal.test.ts`).
- For real-window verification, run `npm run desktop:dev`; check the main
  process log for `[masar]` lines, and `npm run desktop:compile` must succeed
  before packaging changes are considered done.
