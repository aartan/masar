/**
 * Premium task images share the note image URL (`/api/images/<imageId>`); the
 * free local workspace keeps them embedded as data URLs.
 */

import { isSupportedImageMime } from "@/lib/image-file";

export const TASK_IMAGE_URL_PREFIX = "/api/images/";

/** Decoded bytes, for the free/offline embedded fallback. */
export const MAX_EMBEDDED_TASK_IMAGE_BYTES = 2 * 1024 * 1024;

/**
 * Total embedded bytes allowed on one task. Premium attachments store only
 * URLs, so this bound applies to the free/offline fallback and keeps a task
 * detail response and its synced entities reasonably small.
 */
export const MAX_EMBEDDED_TASK_TOTAL_BYTES = 8 * 1024 * 1024;

export const MAX_TASK_IMAGES = 20;

const CACHE_URL_PATTERN = /^\/api\/boards\/[^/]+\/images\/([^/]+)\/cache$/;

export function taskImageUrl(imageId: string): string {
  return `${TASK_IMAGE_URL_PREFIX}${encodeURIComponent(imageId)}`;
}

export function taskImageCacheUrl(boardId: string, imageId: string): string {
  return `/api/boards/${boardId}/images/${encodeURIComponent(imageId)}/cache`;
}

export function taskImageUrlId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.startsWith(TASK_IMAGE_URL_PREFIX)) {
    const id = value.slice(TASK_IMAGE_URL_PREFIX.length).trim();
    return id.length > 0 ? id : null;
  }
  const match = CACHE_URL_PATTERN.exec(value);
  if (!match) return null;
  const id = decodeURIComponent(match[1] ?? "");
  return id.length > 0 ? id : null;
}

export function isImageDataUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("data:")) return false;
  const comma = value.indexOf(",");
  if (comma < 5) return false;
  const metadata = value.slice(5, comma);
  const mime = metadata.split(";", 1)[0] ?? "";
  return isSupportedImageMime(mime);
}

/** Approximate decoded byte size of a base64 data URL. */
export function dataUrlByteSize(value: string): number {
  const comma = value.indexOf(",");
  if (comma < 0) return 0;
  const metadata = value.slice(5, comma);
  const payload = value.slice(comma + 1);
  if (metadata.split(";").some((part) => part.trim().toLowerCase() === "base64")) {
    const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  }
  try {
    return new TextEncoder().encode(decodeURIComponent(payload)).byteLength;
  } catch {
    return payload.length;
  }
}

export function taskImageThumbUrl(imageId: string): string {
  return `${taskImageUrl(imageId)}?variant=thumb`;
}
