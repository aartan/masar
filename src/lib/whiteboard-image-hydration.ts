import { imageReferenceId } from "@/lib/whiteboard-scene";

/**
 * Fetching from R2 can be slow or fail, so hydration has two phases: resolve
 * what the local cache has (the scene renders right away), then the caller
 * fetches the remaining `masar://` references in the background.
 */

export interface HydratedSceneFiles {
  files: Record<string, unknown>;
  /** fileId → remote image id. */
  references: Map<string, string>;
  cachedFileIds: Set<string>;
}

export interface SceneFileCacheReader {
  cached(boardId: string, fileId: string): Promise<Blob | null>;
}

/** Works in Node and browsers (no FileReader). */
export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
}

export async function hydrateSceneFiles(
  boardId: string,
  files: Record<string, unknown>,
  reader: SceneFileCacheReader,
): Promise<HydratedSceneFiles> {
  const hydrated = { ...files };
  const references = new Map<string, string>();
  const cachedFileIds = new Set<string>();

  await Promise.all(
    Object.entries(files).map(async ([fileId, value]) => {
      if (!value || typeof value !== "object") return;
      const file = value as Record<string, unknown>;
      const imageId = imageReferenceId(file.dataURL);
      if (!imageId) return;
      references.set(fileId, imageId);
      try {
        const blob = await reader.cached(boardId, fileId);
        if (!blob) return;
        hydrated[fileId] = { ...file, dataURL: await blobToDataUrl(blob) };
        cachedFileIds.add(fileId);
      } catch {
        // Keep the reference when the cache cannot be read.
      }
    }),
  );

  return { files: hydrated, references, cachedFileIds };
}
