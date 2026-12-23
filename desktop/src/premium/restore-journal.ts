import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import type {
  CloudRestoreResult,
  RestoreJournal,
  RestoreJournalStore,
  RestorePurpose,
} from "./restore";

/**
 * Durable journal for an in-flight online restore. Persisting the backup, the
 * idempotency key and the cloud result lets the main process resume or undo a
 * restore after a crash, network failure or local apply failure.
 */
export function restoreJournalPath(directory: string): string {
  return path.join(directory, "restore-journal.json");
}

function parseJournal(raw: unknown): RestoreJournal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    record.version !== 1 ||
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    typeof record.userId !== "string" ||
    record.userId.length === 0 ||
    (record.phase !== "cloud-pending" && record.phase !== "cloud-restored") ||
    typeof record.createdAt !== "string" ||
    typeof record.updatedAt !== "string"
  ) {
    return null;
  }
  // Older journal files predate the purpose split and were always restores.
  let purpose: RestorePurpose = "restore";
  if (record.purpose !== undefined) {
    if (record.purpose !== "restore" && record.purpose !== "recovery") return null;
    purpose = record.purpose;
  }
  let cloud: CloudRestoreResult | null = null;
  if (record.cloud !== null && record.cloud !== undefined) {
    if (typeof record.cloud !== "object" || Array.isArray(record.cloud)) return null;
    const value = record.cloud as Record<string, unknown>;
    if (typeof value.workspaceRevision !== "number" || !Array.isArray(value.entities)) {
      return null;
    }
    cloud = record.cloud as CloudRestoreResult;
  }
  return {
    version: 1,
    id: record.id,
    userId: record.userId,
    purpose,
    phase: record.phase,
    backup: record.backup,
    cloud,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

async function writeAtomic(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function createFileRestoreJournalStore(directory: string): RestoreJournalStore {
  const filePath = restoreJournalPath(directory);
  return {
    async load(): Promise<RestoreJournal | null> {
      let text: string;
      try {
        text = await readFile(filePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return null;
      }
      return parseJournal(parsed);
    },
    async save(journal: RestoreJournal): Promise<void> {
      await writeAtomic(filePath, JSON.stringify(journal));
    },
    async clear(): Promise<void> {
      await rm(filePath, { force: true });
    },
  };
}
