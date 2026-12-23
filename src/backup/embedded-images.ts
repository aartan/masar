import type { BackupFile } from "./format";

/**
 * Premium cloud sync stores images in R2 and references them with
 * `/api/images/<id>` URLs. A backup exported from the free offline workspace
 * can instead embed images as `data:` URLs, which cloud sync cannot accept as
 * a whole-workspace restore. Detect those before anything is changed so the
 * restore fails with a clear message instead of a generic server error.
 */

function hasDataUrlString(value: unknown): boolean {
  if (typeof value === "string") return /^data:/i.test(value);
  if (Array.isArray(value)) return value.some((item) => hasDataUrlString(item));
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) => hasDataUrlString(item));
  }
  return false;
}

function jsonContainsDataUrl(raw: string): boolean {
  try {
    return hasDataUrlString(JSON.parse(raw));
  } catch {
    return /data:[^\s"'()<>]+/i.test(raw);
  }
}

export function findEmbeddedImageReason(backup: BackupFile): string | null {
  const workspace = backup.workspace;
  for (const row of workspace.task_images) {
    if (/^data:/i.test(row.url.trim())) {
      return `Task image ${row.id} is embedded in the backup instead of referencing cloud storage.`;
    }
  }
  for (const row of workspace.whiteboards) {
    if (jsonContainsDataUrl(row.scene)) {
      return `Whiteboard ${row.board_id} contains embedded image data.`;
    }
  }
  for (const row of workspace.notes) {
    if (jsonContainsDataUrl(row.document)) {
      return `Note ${row.board_id} contains embedded image data.`;
    }
    if (typeof row.markdown === "string" && /data:[^\s"'()<>]+/i.test(row.markdown)) {
      return `Note ${row.board_id} contains embedded image data.`;
    }
  }
  return null;
}

export function backupHasEmbeddedImages(backup: BackupFile): boolean {
  return findEmbeddedImageReason(backup) !== null;
}

export const EMBEDDED_IMAGES_ONLINE_ERROR =
  "This backup contains embedded images and cannot be restored to premium cloud sync. " +
  "Sign out and restore it into the offline workspace instead.";

export function assertNoEmbeddedImagesForOnlineRestore(backup: BackupFile): void {
  if (backupHasEmbeddedImages(backup)) {
    throw new Error(EMBEDDED_IMAGES_ONLINE_ERROR);
  }
}
