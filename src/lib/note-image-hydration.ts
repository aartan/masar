import {
  collectNoteImageIds,
  noteImageCacheUrl,
  noteImageUrl,
  rewriteNoteImageUrls,
} from "@/lib/note-document";

/**
 * Points image URLs at the local cache when a copy exists, so notes render
 * without R2. `canonicalizeNoteDocument` reverses this before saving.
 */

export interface HydratedNoteDocument {
  document: string;
  cachedImageIds: Set<string>;
}

export interface NoteImageCacheReader {
  cached(boardId: string, imageId: string): Promise<Blob | null>;
}

export const apiNoteImageCacheReader: NoteImageCacheReader = {
  async cached(boardId, imageId) {
    try {
      const response = await fetch(noteImageCacheUrl(boardId, imageId), {
        cache: "no-store",
      });
      if (!response.ok) return null;
      return response.blob();
    } catch {
      return null;
    }
  },
};

export async function hydrateNoteImages(
  boardId: string,
  document: string,
  reader: NoteImageCacheReader,
): Promise<HydratedNoteDocument> {
  const imageIds = collectNoteImageIds(document);
  const cachedImageIds = new Set<string>();
  if (imageIds.length === 0) return { document, cachedImageIds };

  const resolved = await Promise.all(
    imageIds.map(async (imageId) => {
      try {
        const blob = await reader.cached(boardId, imageId);
        return blob ? imageId : null;
      } catch {
        return null;
      }
    }),
  );
  for (const imageId of resolved) {
    if (imageId) cachedImageIds.add(imageId);
  }
  if (cachedImageIds.size === 0) return { document, cachedImageIds };

  const hydrated = rewriteNoteImageUrls(document, boardId, (imageId) =>
    imageId !== null && cachedImageIds.has(imageId)
      ? noteImageCacheUrl(boardId, imageId)
      : imageId !== null
        ? noteImageUrl(imageId)
        : null,
  );
  return { document: hydrated, cachedImageIds };
}
