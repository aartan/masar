import * as React from "react";

import type { BlockNoteEditor } from "@blocknote/core";
import { toast } from "sonner";

import { api, errorMessage } from "@/lib/client-api";
import {
  isImageStorageUnavailable,
  uploadImageFile,
  validateImageFile,
} from "@/lib/client-image";
import type { ImageUploadProgress } from "@/lib/client-image";
import {
  useImageUploads,
  type ImageUploads,
} from "@/lib/use-image-uploads";
import { blobToDataUrl } from "@/lib/whiteboard-image-hydration";

/**
 * When image storage is unavailable (free workspace, or premium offline) the
 * upload falls back to an embedded data URL, and `onStoredInCloud` tells the
 * caller so it never claims the image reached R2.
 */

export type NoteImageProgressPhase =
  | "uploading"
  | "processing"
  | "caching"
  | "embedding";

export interface NoteImageProgress {
  phase: NoteImageProgressPhase;
  fraction: number | null;
}

export interface NoteImageUploadOptions {
  imageStorageAvailable?: boolean;
  /** For background retries. */
  silent?: boolean;
  onProgress?: (progress: NoteImageProgress) => void;
  onStoredInCloud?: (stored: boolean) => void;
}

async function embedNoteImage(
  file: File,
  options: NoteImageUploadOptions,
): Promise<string> {
  options.onProgress?.({ phase: "embedding", fraction: null });
  const dataURL = await blobToDataUrl(file);
  options.onStoredInCloud?.(false);
  return dataURL;
}

export async function uploadNoteImage(
  boardId: string,
  file: File,
  options: NoteImageUploadOptions = {},
): Promise<string> {
  const validation = await validateImageFile(file);
  if (!validation.ok) {
    if (!options.silent) {
      toast.error("Only image files can be added to notes", {
        description: `${file.name}: ${validation.message}`,
      });
    }
    throw new Error(validation.message);
  }
  const validatedFile = validation.file;

  if (options.imageStorageAvailable === false) {
    return embedNoteImage(validatedFile, options);
  }

  try {
    const { imageId } = await uploadImageFile(validatedFile, "note", {
      onProgress: (progress: ImageUploadProgress) =>
        options.onProgress?.({
          phase: progress.phase,
          fraction: progress.fraction,
        }),
    });

    // The R2 object exists from here on, even if the optional cache write
    // below fails.
    options.onStoredInCloud?.(true);

    options.onProgress?.({ phase: "caching", fraction: null });
    try {
      const dataURL = await blobToDataUrl(validatedFile);
      await api(
        `/api/boards/${boardId}/images/${encodeURIComponent(imageId)}/cache`,
        {
          method: "PUT",
          body: JSON.stringify({ dataURL }),
        },
      );
    } catch {
      /* The remote copy is already stored; the cache is only a fallback. */
    }

    return `/api/images/${encodeURIComponent(imageId)}`;
  } catch (error) {
    if (!isImageStorageUnavailable(error)) {
      if (!options.silent) {
        toast.error("Could not add image", {
          description: errorMessage(error),
        });
      }
      throw error;
    }
    return embedNoteImage(validatedFile, options);
  }
}

export interface NoteImageUploader {
  /** Stable across renders. */
  uploadFile(file: File, blockId?: string): Promise<string>;
  uploads: ImageUploads;
}

export function useNoteImages(
  boardId: string,
  editorRef: React.RefObject<BlockNoteEditor | null>,
  options: { imageStorageAvailable?: boolean } = {},
): NoteImageUploader {
  const boardIdRef = React.useRef(boardId);
  boardIdRef.current = boardId;
  const imageStorageRef = React.useRef(options.imageStorageAvailable ?? true);
  imageStorageRef.current = options.imageStorageAvailable ?? true;
  const uploads = useImageUploads();
  const { start: startUpload, update: updateUpload, finish: finishUpload } =
    uploads;
  const sequenceRef = React.useRef(0);

  const uploadFile = React.useCallback(
    async (file: File, blockId?: string) => {
      const id = `note-${Date.now()}-${++sequenceRef.current}`;
      startUpload({ id, name: file.name || "Image" });
      updateUpload(id, { phase: "uploading", progress: null });
      let storedInCloud = false;
      try {
        const url = await uploadNoteImage(boardIdRef.current, file, {
          imageStorageAvailable: imageStorageRef.current,
          onStoredInCloud: (stored) => {
            storedInCloud = stored;
          },
          onProgress: (progress) => {
            if (progress.phase === "uploading") {
              updateUpload(id, {
                phase: "uploading",
                progress: progress.fraction,
              });
            } else if (progress.phase === "processing") {
              updateUpload(id, { phase: "processing", progress: null });
            } else {
              updateUpload(id, { phase: "saving", progress: null });
            }
          },
        });

        if (storedInCloud) {
          finishUpload(id, "done", { autoDismissMs: 3_000 });
        } else {
          finishUpload(id, "local", {
            message: imageStorageRef.current
              ? "Cloud upload failed. Stored on this device."
              : "Stored on this device",
            retryable: imageStorageRef.current,
            autoDismissMs: imageStorageRef.current ? undefined : 4_000,
          });
        }
        return url;
      } catch (error) {
        finishUpload(id, "failed", { message: errorMessage(error) });
        // BlockNote inserts a placeholder block before invoking the upload
        // callback. Remove it when validation or storage rejects the file so
        // the note is not left with an empty, unusable block.
        if (blockId) {
          window.setTimeout(() => {
            const instance = editorRef.current;
            if (instance?.getBlock(blockId)) {
              instance.removeBlocks([blockId]);
            }
          }, 0);
        }
        throw error;
      }
    },
    [editorRef, startUpload, updateUpload, finishUpload],
  );

  return { uploadFile, uploads };
}
