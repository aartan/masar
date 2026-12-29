import * as React from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, MessageSquare, PenLine, Scan, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Excalidraw } from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  NormalizedZoomValue,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import "@excalidraw/excalidraw/index.css";
import "./whiteboard-theme.css";

import { BoardSettingsDialog } from "@/components/board/board-dialogs";
import { PageSurface } from "@/components/layout/page-surface";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { useTheme } from "@/components/theme-provider";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { CommentsPanel } from "@/components/shared/comments-panel";
import { ImageUploadDock } from "@/components/shared/image-upload-dock";
import { SaveIndicator } from "@/components/shared/save-indicator";
import { SpaceDescription } from "@/components/shared/space-description";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { api, apiBlob, errorMessage } from "@/lib/client-api";
import {
  IMAGE_ACCEPT,
  isSupportedImageMime,
  SUPPORTED_IMAGE_FORMATS_LABEL,
} from "@/lib/image-file";
import { useDelayedLoading } from "@/lib/use-delayed-loading";
import { useImageUploads } from "@/lib/use-image-uploads";
import { useOnline } from "@/lib/use-online";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import type { BoardSummary, WhiteboardScene } from "@/lib/types";
import { readOnlyLabel, type ReadOnlyReason } from "@/lib/viewer-readonly";
import { blobToDataUrl, hydrateSceneFiles } from "@/lib/whiteboard-image-hydration";
import {
  forgetPendingScene,
  rememberPendingScene,
  takePendingScene,
} from "@/lib/whiteboard-pending-scene";
import { WhiteboardSaveLoop, type WhiteboardSaveStatus } from "@/lib/whiteboard-save-loop";
import {
  centerSceneScroll,
  fileIdsWithEmbeddedImages,
  fitSceneZoom,
  imageReferenceId,
  parseSceneDocument,
  referencedFileIds,
  sceneContentBounds,
  sceneImageReferences,
  serializeWhiteboardScene,
  withoutViewportAppState,
} from "@/lib/whiteboard-scene";

const SAVE_DEBOUNCE_MS = 1_200;

type SaveStatus = WhiteboardSaveStatus;

const cacheReader = {
  cached: async (boardId: string, fileId: string): Promise<Blob | null> => {
    try {
      return await apiBlob(`/api/boards/${boardId}/images/${encodeURIComponent(fileId)}/cache`);
    } catch {
      return null;
    }
  },
};

/**
 * Fetch the remote copies of referenced files in the background. Files that
 * were not served from the local cache are added to the canvas as they land;
 * once a remote copy is confirmed available and displayed, the local cached
 * copy is discarded. Files in `skipFileIds` were already fetched during the
 * blocking load and are left alone.
 */
async function fillRemoteSceneImages(
  boardId: string,
  files: Record<string, unknown>,
  references: Map<string, string>,
  cachedFileIds: Set<string>,
  excalidraw: ExcalidrawImperativeAPI,
  isActive: () => boolean,
  skipFileIds: ReadonlySet<string> = new Set(),
): Promise<void> {
  await Promise.all(
    [...references.entries()].map(async ([fileId, imageId]) => {
      if (skipFileIds.has(fileId)) return;
      try {
        const blob = await apiBlob(`/api/images/${encodeURIComponent(imageId)}`);
        const dataURL = await blobToDataUrl(blob);
        if (!isActive()) return;
        if (!cachedFileIds.has(fileId)) {
          const source = files[fileId] as Record<string, unknown> | undefined;
          excalidraw.addFiles([
            {
              id: fileId,
              mimeType: typeof source?.mimeType === "string" ? source.mimeType : "image/webp",
              dataURL,
            } as BinaryFileData,
          ]);
        }
        if (cachedFileIds.has(fileId)) {
          await api(`/api/boards/${boardId}/images/${encodeURIComponent(fileId)}/cache`, {
            method: "DELETE",
          }).catch(() => undefined);
        }
      } catch {
        // Keep the cached copy (or the reference) and retry on the next visit.
      }
    }),
  );
}

function parseScene(raw: string): ExcalidrawInitialDataState | null {
  try {
    const parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object") return null;
    return {
      elements: Array.isArray(parsed.elements) ? parsed.elements : [],
      appState: {
        ...(parsed.appState ?? {}),
        showWelcomeScreen: false,
      },
      files: parsed.files ?? {},
    };
  } catch {
    return null;
  }
}

function unsupportedUploadFiles(files: File[]): File[] {
  return files.filter((file) => {
    const declared = file.type.trim().toLowerCase();
    if (!declared || declared === "application/octet-stream") return false;
    return !isSupportedImageMime(declared);
  });
}

export function WhiteboardView({
  board: initialBoard,
  readOnly: readOnlyProp,
  readOnlyReason: readOnlyReasonProp = null,
  canComment,
  targetCommentId = null,
}: {
  board: BoardSummary;
  /** Viewer/unknown-permission gating resolved by the board page. */
  readOnly?: boolean;
  /** Why the whiteboard is read-only (archived vs viewer vs revoked). */
  readOnlyReason?: ReadOnlyReason;
  canComment?: boolean;
  /**
   * A notification comment target: opens the comments panel on arrival so
   * the panel can scroll to and highlight the exact comment.
   */
  targetCommentId?: string | null;
}) {
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { projects, refresh, imageStorage } = useWorkspace();
  const online = useOnline();
  const [board, setBoard] = React.useState(initialBoard);
  const [prevInitialBoard, setPrevInitialBoard] = React.useState(initialBoard);
  if (prevInitialBoard !== initialBoard) {
    setPrevInitialBoard(initialBoard);
    setBoard(initialBoard);
  }
  const archived = projects.find((project) => project.id === board.projectId)?.archived ?? false;
  const readOnly = readOnlyProp ?? archived;
  // The board page always passes the reason; standalone callers fall back to
  // the previous archived wording.
  const readOnlyReason: Exclude<ReadOnlyReason, null> = readOnlyReasonProp ?? "archived";

  /** Read through a ref so toggling the setting never reloads the scene. */
  const rememberViewportRef = React.useRef(board.rememberViewport === true);
  React.useEffect(() => {
    rememberViewportRef.current = board.rememberViewport === true;
  }, [board.rememberViewport]);

  const [initialData, setInitialData] = React.useState<ExcalidrawInitialDataState | null>(null);
  const showSceneLoading = useDelayedLoading(initialData === null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<SaveStatus>({ phase: "idle" });
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  // A deep-link target opens the comments panel on arrival — including a
  // fresh mount from elsewhere in the application.
  const [commentsOpen, setCommentsOpen] = React.useState(targetCommentId != null);
  // Notification click-through: arriving with a comment target opens the
  // comments panel so its content can scroll to the comment. Prop-to-state
  // sync happens during render (the target only changes when the URL does),
  // so a manual close stays closed until a new target arrives.
  const [prevTargetCommentId, setPrevTargetCommentId] = React.useState(targetCommentId);
  if (prevTargetCommentId !== targetCommentId) {
    setPrevTargetCommentId(targetCommentId);
    if (targetCommentId) setCommentsOpen(true);
  }
  /** Tracks the board id for the save loop. BoardPage mounts this component
   * with `key={boardId}`, so the id never changes while mounted. */
  const boardIdRef = React.useRef(initialBoard.id);

  const apiRef = React.useRef<ExcalidrawImperativeAPI | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyingRemoteRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  /** fileId → stored image id for files loaded from (or saved to) R2. */
  const externalImagesRef = React.useRef<Map<string, string>>(new Map());
  const cachedFilesRef = React.useRef<Set<string>>(new Set());
  /** Remote fills queued until the Excalidraw instance is ready. */
  const remoteFillRef = React.useRef<{
    boardId: string;
    files: Record<string, unknown>;
    references: Map<string, string>;
    cachedFileIds: Set<string>;
    skipFileIds: Set<string>;
  } | null>(null);
  /** File ids that were already on the canvas when the current scene loaded. */
  const initialFileIdsRef = React.useRef<Set<string>>(new Set());
  /** New files registered with the upload dock for this board. */
  const trackedFileIdsRef = React.useRef<Set<string>>(new Set());
  /** File ids still embedded in the loaded scene (not yet in R2). */
  const embeddedFileIdsRef = React.useRef<Set<string>>(new Set());
  const embeddedStatusRegisteredRef = React.useRef(false);
  const uploadSequenceRef = React.useRef(0);
  const uploads = useImageUploads();
  const {
    start: startUpload,
    update: updateUpload,
    finish: finishUpload,
    dismiss: dismissUpload,
  } = uploads;
  const imageStorageRef = React.useRef(imageStorage);
  React.useEffect(() => {
    imageStorageRef.current = imageStorage;
  }, [imageStorage]);

  /**
   * Owns dirty-state tracking and serializes saves so slow image uploads can
   * never produce overlapping PUTs or stale canonical scenes. Created once on
   * mount; its callbacks read refs so they always see current values.
   */
  const loopRef = React.useRef<WhiteboardSaveLoop | null>(null);
  React.useEffect(() => {
    loopRef.current = new WhiteboardSaveLoop({
      save: async (serialized) => {
        const embeddedFileIds = fileIdsWithEmbeddedImages(serialized, externalImagesRef.current);
        const inFlight = new Set(embeddedFileIds);
        for (const fileId of inFlight) {
          updateUpload(fileId, {
            phase: imageStorageRef.current ? "uploading" : "saving",
            progress: null,
            message: null,
          });
        }

        let result: { scene: WhiteboardScene };
        try {
          result = await api<{ scene: WhiteboardScene }>(
            `/api/boards/${boardIdRef.current}/scene`,
            {
              method: "PUT",
              body: JSON.stringify({ scene: serialized }),
            },
          );
        } catch (error) {
          for (const fileId of inFlight) {
            finishUpload(fileId, "failed", {
              message: errorMessage(error),
              retryable: imageStorageRef.current,
            });
          }
          throw error;
        }

        const saved = result.scene.scene || "{}";
        // The server may have replaced embedded images with references, so
        // the canonical saved scene (not the request body) is what we
        // compare against next time.
        externalImagesRef.current = sceneImageReferences(saved);
        for (const fileId of inFlight) {
          if (externalImagesRef.current.has(fileId)) {
            finishUpload(fileId, "done", { autoDismissMs: 3_000 });
          } else if (imageStorageRef.current) {
            finishUpload(fileId, "failed", {
              message: "Cloud upload failed. Stored on this device.",
              retryable: true,
            });
          } else {
            finishUpload(fileId, "local", {
              message: "Stored on this device",
              autoDismissMs: 4_000,
            });
          }
        }
        // A retried image can become referenced in a later save even when
        // it was not the file that triggered this one.
        const savedFileIds = new Set(Object.keys(parseSceneDocument(saved)?.files ?? {}));
        for (const fileId of trackedFileIdsRef.current) {
          if (externalImagesRef.current.has(fileId)) {
            finishUpload(fileId, "done", { autoDismissMs: 3_000 });
          } else if (!savedFileIds.has(fileId)) {
            // The image was removed before the save finished; its dock item
            // no longer represents anything on the canvas.
            dismissUpload(fileId);
          }
        }
        return saved;
      },
      onStatus: (next) => {
        setStatus(next);
        // Once everything is persisted the in-memory handoff for this board
        // can be dropped.
        if (next.phase === "saved") forgetPendingScene(boardIdRef.current);
      },
    });
  }, [startUpload, updateUpload, finishUpload, dismissUpload]);

  const startRemoteFill = React.useCallback(
    (
      files: Record<string, unknown>,
      references: Map<string, string>,
      cachedFileIds: Set<string>,
      skipFileIds: Set<string> = new Set(),
    ) => {
      const excalidraw = apiRef.current;
      if (excalidraw) {
        void fillRemoteSceneImages(
          boardIdRef.current,
          files,
          references,
          cachedFileIds,
          excalidraw,
          () => mountedRef.current,
          skipFileIds,
        );
      } else {
        remoteFillRef.current = {
          boardId: boardIdRef.current,
          files,
          references,
          cachedFileIds,
          skipFileIds,
        };
      }
    },
    [],
  );

  React.useEffect(() => {
    let active = true;
    void api<{ scene: WhiteboardScene }>(`/api/boards/${board.id}/scene`)
      .then(async (result) => {
        if (!active) return;
        const raw = result.scene.scene || "{}";
        // Prefer unsaved work from a previous mount (the user navigated away
        // while a save was still in flight, so the persisted scene can lag
        // behind the canvas).
        const pending = takePendingScene(board.id, raw);
        const source = pending ?? raw;
        const parsed = parseScene(source);
        const hydrated = await hydrateSceneFiles(
          board.id,
          (parsed?.files ?? {}) as Record<string, unknown>,
          cacheReader,
        );
        if (!active) return;
        // Block the first paint only on referenced images missing from the
        // local cache. A fetch failure keeps the reference for the background
        // fill to retry instead of blocking forever.
        const preloadedFileIds = new Set<string>();
        await Promise.all(
          [...hydrated.references.entries()].map(async ([fileId, imageId]) => {
            if (hydrated.cachedFileIds.has(fileId)) return;
            try {
              const blob = await apiBlob(`/api/images/${encodeURIComponent(imageId)}`);
              const dataURL = await blobToDataUrl(blob);
              const file = hydrated.files[fileId];
              if (file && typeof file === "object") {
                hydrated.files[fileId] = {
                  ...(file as Record<string, unknown>),
                  dataURL,
                };
                preloadedFileIds.add(fileId);
              }
            } catch {
              // Keep the reference; the background fill retries it.
            }
          }),
        );
        if (!active) return;
        const loop = loopRef.current;
        if (loop) loop.setSavedScene(raw);
        externalImagesRef.current = hydrated.references;
        initialFileIdsRef.current = new Set(Object.keys(hydrated.files));
        const embeddedFileIds = fileIdsWithEmbeddedImages(source, hydrated.references);
        embeddedFileIdsRef.current = new Set(embeddedFileIds);

        // Surface embedded images in premium workspaces before continuing a
        // pending save, so its upload progress has a dock item to update.
        if (imageStorageRef.current && !readOnly) {
          let index = 0;
          for (const fileId of embeddedFileIds) {
            if (trackedFileIdsRef.current.has(fileId)) continue;
            trackedFileIdsRef.current.add(fileId);
            startUpload({
              id: fileId,
              name: `Image ${++index}`,
              retryable: true,
            });
            finishUpload(fileId, "local", {
              message: "Stored on this device. Upload to cloud storage.",
              retryable: true,
            });
          }
          embeddedStatusRegisteredRef.current = true;
        }

        // Files that still hold a `masar://` reference are not renderable
        // yet; leave them out so the background remote fill can add them (a
        // file already present in the scene is never updated by addFiles).
        const renderableFiles = Object.fromEntries(
          Object.entries(hydrated.files).filter(
            ([, file]) =>
              typeof file === "object" &&
              file !== null &&
              !imageReferenceId((file as Record<string, unknown>).dataURL),
          ),
        ) as Record<string, unknown>;
        // Boards with "Remember my view" restore the saved zoom and scroll.
        // Otherwise fit the content in the canvas and center it: Excalidraw's
        // scroll-to-content heuristic centers a scene wider than the canvas on
        // the element closest to the viewport corner instead of the whole
        // content, so the fitted view is computed from the scene bounds here.
        if (parsed && !rememberViewportRef.current) {
          const bounds = sceneContentBounds(parsed.elements ?? []);
          const container = containerRef.current;
          if (bounds && container && container.clientWidth > 0 && container.clientHeight > 0) {
            const viewport = { width: container.clientWidth, height: container.clientHeight };
            const rawZoom = parsed.appState?.zoom as unknown;
            const storedZoom =
              rawZoom && typeof rawZoom === "object" && "value" in rawZoom
                ? (rawZoom as { value?: unknown }).value
                : rawZoom;
            const zoom = fitSceneZoom(
              bounds,
              viewport,
              typeof storedZoom === "number" ? storedZoom : 1,
            );
            parsed.appState = {
              ...parsed.appState,
              zoom: { value: zoom as NormalizedZoomValue },
              ...centerSceneScroll(bounds, viewport, zoom),
            };
          }
        }
        setInitialData(
          parsed
            ? {
                ...parsed,
                files: renderableFiles as unknown as BinaryFiles,
              }
            : {
                elements: [],
                appState: { showWelcomeScreen: false },
                files: renderableFiles as unknown as BinaryFiles,
              },
        );
        // Continue the interrupted save so the pending scene reaches the
        // database (and the upload finishes in the background).
        if (pending) {
          const loop = loopRef.current;
          if (loop) {
            loop.change(pending);
            loop.flush();
          }
        }
        if (hydrated.references.size > 0) {
          startRemoteFill(
            (parsed?.files ?? {}) as Record<string, unknown>,
            hydrated.references,
            hydrated.cachedFileIds,
            preloadedFileIds,
          );
        }
      })
      .catch((error: unknown) => {
        if (active) setLoadError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [board.id, startRemoteFill, startUpload, finishUpload, readOnly]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Archived boards are read-only; embedded images stay local.
  React.useEffect(() => {
    if (embeddedStatusRegisteredRef.current || !imageStorage || readOnly) {
      return;
    }
    embeddedStatusRegisteredRef.current = true;
    let index = 0;
    for (const fileId of embeddedFileIdsRef.current) {
      if (trackedFileIdsRef.current.has(fileId)) continue;
      trackedFileIdsRef.current.add(fileId);
      startUpload({
        id: fileId,
        name: `Image ${++index}`,
        retryable: true,
      });
      finishUpload(fileId, "local", {
        message: "Stored on this device. Upload to cloud storage.",
        retryable: true,
      });
    }
  }, [imageStorage, readOnly, startUpload, finishUpload]);

  /**
   * Re-send the current scene even though its content is unchanged, so the
   * server can retry externalising embedded images. Queued first so the save
   * loop bypasses its embedded-vs-reference equivalence check.
   */
  const retryImages = React.useCallback(() => {
    const excalidraw = apiRef.current;
    const loop = loopRef.current;
    if (!excalidraw || !loop) return;

    const elements = excalidraw.getSceneElements();
    const files = excalidraw.getFiles() as unknown as Record<string, unknown>;
    const usedFiles = referencedFileIds(elements);
    const embedded = Object.keys(files).filter(
      (fileId) => usedFiles.has(fileId) && !externalImagesRef.current.has(fileId),
    );
    if (embedded.length === 0) return;

    for (const fileId of embedded) {
      if (!trackedFileIdsRef.current.has(fileId)) {
        trackedFileIdsRef.current.add(fileId);
        startUpload({
          id: fileId,
          name: `Image ${++uploadSequenceRef.current}`,
          retryable: true,
        });
      }
      updateUpload(fileId, {
        phase: "queued",
        progress: null,
        message: null,
        retryable: true,
      });
    }

    const serialized = serializeWhiteboardScene(
      {
        elements,
        appState: excalidraw.getAppState() as unknown as Record<string, unknown>,
        files,
      },
      externalImagesRef.current,
    );
    loop.change(serialized, { force: true });
    loop.flush();
  }, [startUpload, updateUpload]);

  const previousOnlineRef = React.useRef(online);
  React.useEffect(() => {
    const wasOnline = previousOnlineRef.current;
    previousOnlineRef.current = online;
    if (!wasOnline && online && imageStorageRef.current && !readOnly) {
      retryImages();
    }
  }, [online, readOnly, retryImages]);

  /**
   * Excalidraw owns its file input, paste handler, and drop handler. Block
   * unsupported files in the capture phase so they never reach the canvas.
   * The save endpoints validate again, but this gives immediate feedback.
   */
  React.useEffect(() => {
    if (readOnly) return;
    const container = containerRef.current;
    if (!container) return;

    const within = (target: EventTarget | null): boolean =>
      target instanceof Node && container.contains(target);

    const reject = (files: File[]): boolean => {
      const invalid = unsupportedUploadFiles(files);
      if (invalid.length === 0) return false;

      const names = invalid.map((file) => file.name).join(", ");
      toast.error("Only image files can be added to whiteboards", {
        description: `${names}: choose ${SUPPORTED_IMAGE_FORMATS_LABEL} images.`,
      });
      return true;
    };

    const handleDrop = (event: DragEvent) => {
      if (!within(event.target)) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!reject(files)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target;
      const active = document.activeElement;
      if (!within(target) && !(active instanceof Node && container.contains(active))) {
        return;
      }
      const files = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      if (!reject(files)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const handleChange = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "file") {
        return;
      }
      if (!container.contains(target)) return;
      const files = Array.from(target.files ?? []);
      if (!reject(files)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      target.value = "";
    };

    document.addEventListener("drop", handleDrop, true);
    document.addEventListener("paste", handlePaste, true);
    document.addEventListener("change", handleChange, true);

    const applyAccept = () => {
      container.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((input) => {
        if (input.accept !== IMAGE_ACCEPT) input.accept = IMAGE_ACCEPT;
      });
    };
    applyAccept();
    const observer = new MutationObserver(applyAccept);
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["accept", "type"],
    });

    return () => {
      document.removeEventListener("drop", handleDrop, true);
      document.removeEventListener("paste", handlePaste, true);
      document.removeEventListener("change", handleChange, true);
      observer.disconnect();
    };
  }, [readOnly]);

  const refreshFromSync = React.useCallback(async () => {
    // Never replace a canvas with pending or in-flight local edits.
    const excalidraw = apiRef.current;
    const loop = loopRef.current;
    if (initialData === null || !loop || loop.pendingScene !== null || !excalidraw) {
      return;
    }
    try {
      const result = await api<{ scene: WhiteboardScene }>(`/api/boards/${board.id}/scene`);
      const remote = result.scene.scene || "{}";
      if (remote === loop.lastSavedScene) return;
      const parsed = parseScene(remote);
      if (!parsed) return;

      const hydrated = await hydrateSceneFiles(
        board.id,
        (parsed.files ?? {}) as Record<string, unknown>,
        cacheReader,
      );
      // A local edit may have started while the scene was loading.
      if (loop.pendingScene !== null) return;

      loop.setSavedScene(remote);
      externalImagesRef.current = hydrated.references;
      applyingRemoteRef.current = true;
      window.setTimeout(() => {
        applyingRemoteRef.current = false;
      }, 1_000);
      excalidraw.updateScene({
        elements: parsed.elements,
        // Remote viewport changes must never move the local view: restore the
        // elements and scene state but keep the current zoom and scroll.
        appState: withoutViewportAppState(parsed.appState) as unknown as AppState,
      });
      const files = Object.values(hydrated.files).filter(
        (file) =>
          typeof file === "object" &&
          file !== null &&
          !imageReferenceId((file as Record<string, unknown>).dataURL),
      ) as BinaryFileData[];
      if (files.length > 0) excalidraw.addFiles(files);
      if (hydrated.references.size > 0) {
        startRemoteFill(
          (parsed.files ?? {}) as Record<string, unknown>,
          hydrated.references,
          hydrated.cachedFileIds,
        );
      }
      setStatus({ phase: "saved", at: Date.now() });
    } catch {
      /* Keep the current canvas if a background refresh fails. */
    }
  }, [board.id, initialData, startRemoteFill]);

  useOnSyncComplete(() => {
    void refreshFromSync();
  });

  const handleChange = React.useCallback(
    (elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (readOnly || applyingRemoteRef.current) return;

      // Retain newly added images in the local cache immediately so they
      // survive navigation before the scene save lands. Existing files and
      // externally stored images are skipped.
      const newlyTracked: string[] = [];
      for (const [fileId, file] of Object.entries(files)) {
        if (cachedFilesRef.current.has(fileId)) continue;
        const dataURL = (file as { dataURL?: unknown }).dataURL;
        if (typeof dataURL !== "string" || !dataURL.startsWith("data:")) {
          cachedFilesRef.current.add(fileId);
          continue;
        }
        cachedFilesRef.current.add(fileId);
        if (externalImagesRef.current.has(fileId)) continue;
        if (!initialFileIdsRef.current.has(fileId) && !trackedFileIdsRef.current.has(fileId)) {
          trackedFileIdsRef.current.add(fileId);
          newlyTracked.push(fileId);
          startUpload({
            id: fileId,
            name: `Image ${++uploadSequenceRef.current}`,
            retryable: true,
          });
        }
        void api(`/api/boards/${boardIdRef.current}/images/${encodeURIComponent(fileId)}/cache`, {
          method: "PUT",
          body: JSON.stringify({ dataURL }),
        }).catch(() => undefined);
      }

      const serialized = serializeWhiteboardScene(
        {
          elements,
          appState: appState as unknown as Record<string, unknown>,
          files: files as unknown as Record<string, unknown>,
        },
        externalImagesRef.current,
      );
      // Excalidraw re-emits onChange after any parent re-render (including a
      // save status update). Ignore identical snapshots so failed saves keep
      // their error/retry state instead of scheduling another attempt.
      const loop = loopRef.current;
      if (!loop || loop.pendingScene === serialized) return;

      // Drop dock entries for images that were added and removed again before
      // a save could include them.
      const serializedFileIds = new Set(Object.keys(parseSceneDocument(serialized)?.files ?? {}));
      for (const fileId of trackedFileIdsRef.current) {
        if (
          !newlyTracked.includes(fileId) &&
          !serializedFileIds.has(fileId) &&
          !externalImagesRef.current.has(fileId)
        ) {
          trackedFileIdsRef.current.delete(fileId);
          dismissUpload(fileId);
        }
      }

      loop.change(serialized);
      if (loop.isContentSaved(serialized)) {
        forgetPendingScene(boardIdRef.current);
        if (!loop.saving) {
          // The canvas matches what is persisted (for example an edit was
          // undone back to the saved state). Normalize the indicator instead
          // of leaving it stuck at "Unsaved changes".
          setStatus((current) =>
            current.phase === "saved" ? current : { phase: "saved", at: Date.now() },
          );
        }
        // While a save is in flight the loop has queued this state and emits
        // the final status when the drain finishes.
        return;
      }
      // Keep the unsaved state available for the next mount of this board.
      rememberPendingScene(boardIdRef.current, serialized);
      setStatus((current) => (current.phase === "unsaved" ? current : { phase: "unsaved" }));
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (newlyTracked.length > 0) {
        // Start storing new images immediately instead of leaving the dock
        // idle for the full debounce window.
        debounceRef.current = null;
        loop.flush();
      } else {
        debounceRef.current = setTimeout(() => {
          debounceRef.current = null;
          loopRef.current?.flush();
        }, SAVE_DEBOUNCE_MS);
      }
    },
    [readOnly, startUpload, dismissUpload],
  );

  // Flush an outstanding edit on unmount so navigating away never loses work.
  React.useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      const loop = loopRef.current;
      if (!loop) return;
      const pending = loop.pendingScene;
      if (pending && !loop.isContentSaved(pending) && !loop.saving) {
        // Fire-and-forget: the component is going away. When a save is still
        // in flight the loop drains this pending state itself after unmount,
        // so the flush must not race it.
        void api(`/api/boards/${board.id}/scene`, {
          method: "PUT",
          body: JSON.stringify({ scene: pending }),
        }).catch(() => undefined);
      }
    };
  }, [board.id]);

  function retry() {
    const loop = loopRef.current;
    if (loop && loop.pendingScene !== null) loop.flush();
  }

  /** Persists the remember-viewport preference; the canvas itself is left alone. */
  const toggleRememberViewport = React.useCallback(
    (checked: boolean) => {
      const previous = board;
      setBoard({ ...board, rememberViewport: checked });
      void api<{ board: BoardSummary }>(`/api/boards/${board.id}`, {
        method: "PATCH",
        body: JSON.stringify({ rememberViewport: checked }),
      })
        .then(({ board: saved }) => {
          setBoard(saved);
          void refresh();
        })
        .catch((error: unknown) => {
          setBoard(previous);
          toast.error("Could not update the whiteboard", {
            description: errorMessage(error),
          });
        });
    },
    [board, refresh],
  );

  const fitToContent = React.useCallback(() => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const elements = excalidraw.getSceneElements();
    if (elements.length === 0) return;
    excalidraw.scrollToContent(elements, { fitToViewport: true });
  }, []);

  const hasContent = (initialData?.elements?.length ?? 0) > 0;

  async function deleteBoard() {
    try {
      await api(`/api/boards/${board.id}`, { method: "DELETE" });
      setDeleteOpen(false);
      void refresh();
      navigate("/");
    } catch (error) {
      setStatus({ phase: "error", message: errorMessage(error) });
    }
  }

  if (loadError) {
    return (
      <div className="grid h-full place-items-center px-6">
        <div className="max-w-sm text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-destructive/10 text-destructive">
            <AlertTriangle className="size-5" />
          </span>
          <h1 className="font-display mt-4 text-xl font-semibold">
            Could not load this whiteboard
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{loadError}</p>
          <Button className="mt-5" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageSurface className="relative flex h-full flex-col">
        <div className="flex items-center gap-3 border-b border-border/60 bg-background/65 px-4 py-3 sm:px-6">
          <PenLine className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-display text-[15px] font-semibold">{board.name}</h1>
              {readOnly && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  {readOnlyLabel(readOnlyReason)}
                </span>
              )}
            </div>
            <SpaceDescription description={board.description} />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <SaveIndicator status={status} onRetry={retry} />
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={commentsOpen ? "Hide comments" : "Show comments"}
              aria-pressed={commentsOpen}
              data-selected={commentsOpen || undefined}
              onClick={() => setCommentsOpen((open) => !open)}
            >
              <MessageSquare className="size-3.5" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon-sm" aria-label="Whiteboard view options">
                  <Scan className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem
                  checked={board.rememberViewport}
                  disabled={readOnly}
                  onCheckedChange={toggleRememberViewport}
                >
                  Remember my view
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!hasContent} inset onSelect={fitToContent}>
                  Fit to content
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {!readOnly && (
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => setSettingsOpen(true)}
                aria-label="Whiteboard settings"
              >
                <Settings2 className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={containerRef}
            className="masar-whiteboard min-h-0 flex-1"
            onKeyDownCapture={(event) => {
              // The help button is hidden; also swallow its "?" shortcut so the
              // help dialog can't be opened from the whiteboard.
              if (event.key === "?") {
                event.stopPropagation();
                event.preventDefault();
              }
            }}
          >
            {initialData === null ? (
              showSceneLoading ? (
                <div
                  className="grid h-full place-items-center text-muted-foreground"
                  role="status"
                  aria-live="polite"
                >
                  <div className="flex items-center gap-2 text-[12.5px]">
                    <Skeleton className="size-5 rounded-full" />
                    Loading whiteboard…
                  </div>
                </div>
              ) : (
                <div className="h-full" aria-busy="true" />
              )
            ) : (
              <Excalidraw
                excalidrawAPI={(instance) => {
                  apiRef.current = instance;
                  const pending = remoteFillRef.current;
                  if (pending) {
                    remoteFillRef.current = null;
                    void fillRemoteSceneImages(
                      pending.boardId,
                      pending.files,
                      pending.references,
                      pending.cachedFileIds,
                      instance,
                      () => mountedRef.current,
                      pending.skipFileIds,
                    );
                  }
                }}
                initialData={initialData}
                theme={resolvedTheme}
                viewModeEnabled={readOnly}
                onChange={handleChange}
                UIOptions={{ canvasActions: { loadScene: false } }}
              />
            )}
          </div>
          <CommentsPanel
            boardId={board.id}
            open={commentsOpen}
            targetCommentId={targetCommentId}
            readOnly={readOnly}
            canComment={canComment ?? !archived}
            onClose={() => setCommentsOpen(false)}
          />
        </div>
        <ImageUploadDock
          uploads={uploads}
          onRetry={imageStorage && !readOnly ? retryImages : undefined}
        />
      </PageSurface>
      <BoardSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        board={board}
        onSaved={(saved) => {
          setBoard(saved);
          void refresh();
        }}
        onRequestDelete={() => {
          setSettingsOpen(false);
          setDeleteOpen(true);
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${board.name}?`}
        description="The whiteboard canvas will be permanently deleted. This cannot be undone."
        confirmLabel="Delete whiteboard"
        onConfirm={deleteBoard}
      />
    </>
  );
}
