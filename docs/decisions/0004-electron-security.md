# 0004 — Electron security model

- **Status:** accepted
- **Date:** 2026-12-27

## Context

The renderer loads rich content (notes, whiteboards, user-uploaded images) and
speaks to a local API; a compromised renderer must not gain Node/Electron
powers or access to premium credentials.

## Decision

- BrowserWindow runs with `contextIsolation: true`, `nodeIntegration: false`,
  and `sandbox: true`.
- The renderer accesses Electron only through a context-isolated preload
  bridge (`window.masarDesktop` → `ipcRenderer.invoke("masar:…")`).
- Premium session tokens are stored by the main process, encrypted with
  `safeStorage` (file mode 0600); the renderer never sees the token.
- Every IPC handler validates its `unknown` arguments with zod before use.

## Consequences

- Renderer code must guard `typeof window !== "undefined"` because the same
  bundle also runs in the browser (dev server, Playwright).
- On Linux, token encryption requires a system keyring;
  `MASAR_ALLOW_PLAINTEXT_TOKEN=1` is an explicit development-only fallback.
