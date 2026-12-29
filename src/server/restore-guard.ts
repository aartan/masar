/**
 * Single-process guard that blocks user-facing writes through the loopback API
 * while a workspace restore is replacing the local database. The restore
 * orchestrator toggles it from the Electron main process (mirroring the sync
 * pause); the renderer receives a clear 503 instead of silently losing an edit
 * that lands on the pre-restore state.
 */
let writeBlocked = false;

export function setLocalWriteBlocked(blocked: boolean): void {
  writeBlocked = blocked;
}

export function localWritesBlocked(): boolean {
  return writeBlocked;
}

/**
 * Run `fn` with user-facing loopback writes refused. Used by the restore and
 * recovery handlers so a renderer edit landing mid-replace is answered with a
 * clear 503 instead of being silently wiped by the replacement.
 */
export async function withLocalWriteBlocked<T>(fn: () => Promise<T>): Promise<T> {
  setLocalWriteBlocked(true);
  try {
    return await fn();
  } finally {
    setLocalWriteBlocked(false);
  }
}

/** Route prefixes whose mutations are user-facing edits (the restore's own
 * `/api/sync/*` and `/api/backup/*` endpoints stay usable). */
const BLOCKED_WRITE_PREFIXES = [
  "/api/projects",
  "/api/boards",
  "/api/folders",
  "/api/tasks",
  "/api/workspace",
  "/api/images",
  "/api/collaboration",
];

export function isBlockedWrite(method: string, path: string): boolean {
  if (!writeBlocked) return false;
  if (method === "GET" || method === "OPTIONS" || method === "HEAD") return false;
  return BLOCKED_WRITE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}
