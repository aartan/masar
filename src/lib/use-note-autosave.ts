import * as React from "react";

import type { BlockNoteEditor } from "@blocknote/core";

import { api } from "@/lib/client-api";
import {
  canonicalizeNoteDocument,
  noteDocumentsEquivalent,
} from "@/lib/note-document";
import {
  forgetPendingDocument,
  rememberPendingDocument,
} from "@/lib/note-pending-document";
import { NoteSaveLoop, type NoteSaveStatus } from "@/lib/note-save-loop";
import type { NoteDocument, NoteFormat } from "@/lib/types";

const SAVE_DEBOUNCE_MS = 1_200;

/**
 * Owns dirty-state tracking and save serialization for one note, in either
 * authoring format.
 *
 * A fresh {@link NoteSaveLoop} is created whenever the board changes, with
 * the board id captured inside the loop: an asynchronous save can therefore
 * never be written to a different board than the one it was queued for, and
 * a loop abandoned by a board switch stops emitting status immediately while
 * still letting an in-flight save finish persisting its queued work.
 *
 * The note's format is read through a ref at save time, so the same loop
 * persists both rich documents and markdown sources without ever writing one
 * format into the other's column. Rich documents keep the image-URL-aware
 * equivalence; markdown sources compare as plain strings so switching modes
 * never triggers unnecessary saves.
 *
 * Remote content applications are distinguished from user edits by content:
 * {@link beginRemoteApplication} records the exact serialized content the
 * editor will echo back; the first identical change is treated as the remote
 * echo and does not trigger a save. Any differing change is a user edit. No
 * timers are involved.
 */

export interface NoteAutosave {
  /** Current save status, for the header indicator. */
  status: NoteSaveStatus;
  /** Timestamp of the last successful save, or null. */
  lastSavedAt: number | null;
  /**
   * Adopt a persisted rich document without saving it (initial load, sync
   * refresh). No-op while the loop for `boardId` is not constructed yet or
   * was abandoned.
   */
  setSavedDocument(document: string, updatedAt?: string | null): void;
  /** Adopt a persisted markdown source without saving it. */
  setSavedMarkdown(markdown: string, updatedAt?: string | null): void;
  /**
   * Record the rich editor's current state. Identical echoes of a remote
   * application are ignored; everything else is debounced into the save
   * loop and mirrored into the pending-content registry.
   */
  handleEditorChange(editor: BlockNoteEditor): void;
  /** Record the markdown source's current state (same flow as above). */
  handleMarkdownChange(source: string): void;
  /** Mark that the next identical content change is a remote echo. */
  beginRemoteApplication(format: NoteFormat, serialized: string): void;
  /**
   * Queue an exact serialized content for saving immediately (used to
   * continue an interrupted save adopted from the pending registry).
   */
  adoptAndFlush(format: NoteFormat, serialized: string): void;
  /**
   * Persist a format switch immediately. The switch is a real content-state
   * change (the note's format plus its new content), so it flushes at once
   * instead of waiting for the debounce.
   */
  switchFormat(format: NoteFormat, content: string): void;
  /**
   * Confirm that everything is persisted and show "Saved" — used after a
   * clean load or after a remote content application.
   */
  markSaved(): void;
  /** Retry persisting the queued content after an error. */
  retry(): void;
  /** The current save loop (for sync refresh guards). */
  loop(): NoteSaveLoop | null;
}

interface OwnedLoop {
  boardId: string;
  loop: NoteSaveLoop;
}

interface RemoteEchoMarker {
  format: NoteFormat;
  serialized: string;
}

export function useNoteAutosave({
  boardId,
  readOnly,
}: {
  boardId: string;
  readOnly: boolean;
}): NoteAutosave {
  const [status, setStatus] = React.useState<NoteSaveStatus>({ phase: "idle" });
  const [lastSavedAt, setLastSavedAt] = React.useState<number | null>(null);

  const ownedRef = React.useRef<OwnedLoop | null>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Exact serialized content of the pending remote echo, or null. */
  const markerRef = React.useRef<RemoteEchoMarker | null>(null);
  const boardIdRef = React.useRef(boardId);
  boardIdRef.current = boardId;
  /** The format the save loop persists right now. */
  const formatRef = React.useRef<NoteFormat>("rich");

  const persistNow = React.useCallback(
    (targetBoardId: string, serialized: string) => {
      const format = formatRef.current;
      void api(`/api/boards/${targetBoardId}/document`, {
        method: "PUT",
        body: JSON.stringify(
          format === "markdown"
            ? { format: "markdown", markdown: serialized }
            : {
                format: "rich",
                document: canonicalizeNoteDocument(serialized, targetBoardId),
              },
        ),
      }).catch(() => undefined);
    },
    [],
  );

  // Own one save loop per board. When the board changes, the cleanup hands
  // any unsaved work over to a fire-and-forget save for the previous board
  // and detaches the old loop (it stops emitting status but drains its
  // in-flight save silently); the new loop captures the new board id.
  React.useEffect(() => {
    const targetBoardId = boardId;
    setStatus({ phase: "idle" });
    setLastSavedAt(null);
    formatRef.current = "rich";
    ownedRef.current = {
      boardId,
      loop: new NoteSaveLoop({
        boardId: targetBoardId,
        save: async (saveBoardId, serialized) => {
          const format = formatRef.current;
          const result = await api<{ document: NoteDocument }>(
            `/api/boards/${saveBoardId}/document`,
            {
              method: "PUT",
              body: JSON.stringify(
                format === "markdown"
                  ? { format: "markdown", markdown: serialized }
                  : {
                      format: "rich",
                      document: canonicalizeNoteDocument(
                        serialized,
                        saveBoardId,
                      ),
                    },
              ),
            },
          );
          const stored =
            format === "markdown"
              ? result.document.markdown ?? ""
              : result.document.document || "[]";
          return {
            document: stored,
            updatedAt: result.document.updatedAt ?? null,
          };
        },
        onStatus: (next) => {
          setStatus(next);
          if (next.phase === "saved") {
            setLastSavedAt(next.at);
            // The persisted state now matches; drop the in-memory handoff.
            forgetPendingDocument(targetBoardId);
          }
        },
        isEquivalent: (a, b) =>
          formatRef.current === "markdown"
            ? a === b
            : noteDocumentsEquivalent(a, b, targetBoardId),
      }),
    };
    return () => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      // Persist the newest unsaved content directly when the component (or
      // this board's loop) goes away and no save is in flight; an in-flight
      // drain persists its queue silently after dispose.
      const pending = owned.loop.pendingDocument;
      if (
        pending &&
        !owned.loop.isContentSaved(pending) &&
        !owned.loop.saving
      ) {
        persistNow(boardId, pending);
      }
      owned.loop.dispose();
      ownedRef.current = null;
    };
  }, [boardId, persistNow]);

  // Retry queued saves automatically when connectivity returns.
  React.useEffect(() => {
    const handleOnline = () => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      if (owned.loop.pendingDocument !== null) owned.loop.flush();
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [boardId]);

  const setSavedDocument = React.useCallback(
    (document: string, updatedAt?: string | null) => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      formatRef.current = "rich";
      owned.loop.setSavedDocument(document, updatedAt ?? null);
    },
    [boardId],
  );

  const setSavedMarkdown = React.useCallback(
    (markdown: string, updatedAt?: string | null) => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      formatRef.current = "markdown";
      owned.loop.setSavedDocument(markdown, updatedAt ?? null);
    },
    [boardId],
  );

  /** Shared change path for both formats: echo skip, debounce, registry. */
  const recordChange = React.useCallback(
    (format: NoteFormat, serialized: string) => {
      if (readOnly) return;
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      const loop = owned.loop;
      formatRef.current = format;

      // The first change after a remote application echoes the applied
      // content exactly; consume the marker and skip it. A differing change
      // is a user edit — consume the marker and treat it normally.
      if (markerRef.current !== null) {
        const marker = markerRef.current;
        markerRef.current = null;
        const equivalent =
          marker.format === "markdown"
            ? marker.serialized === serialized
            : noteDocumentsEquivalent(serialized, marker.serialized, boardId);
        if (equivalent) return;
      }

      loop.change(serialized);
      if (loop.isContentSaved(serialized)) {
        forgetPendingDocument(boardId);
        if (!loop.saving) {
          // The content matches what is persisted (for example an edit was
          // undone back to the saved state). Normalize the indicator instead
          // of leaving it stuck at "Unsaved changes".
          setStatus((current) =>
            current.phase === "saved"
              ? current
              : { phase: "saved", at: Date.now() },
          );
        }
        return;
      }

      // Keep the unsaved state available for the next mount of this board.
      rememberPendingDocument(boardId, format, serialized);
      setStatus((current) =>
        current.phase === "unsaved" ? current : { phase: "unsaved" },
      );
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        const owned = ownedRef.current;
        if (owned && owned.boardId === boardId) owned.loop.flush();
      }, SAVE_DEBOUNCE_MS);
    },
    [boardId, readOnly],
  );

  const handleEditorChange = React.useCallback(
    (instance: BlockNoteEditor) => {
      recordChange("rich", JSON.stringify(instance.document));
    },
    [recordChange],
  );

  const handleMarkdownChange = React.useCallback(
    (source: string) => {
      recordChange("markdown", source);
    },
    [recordChange],
  );

  const beginRemoteApplication = React.useCallback(
    (format: NoteFormat, serialized: string) => {
      markerRef.current = { format, serialized };
    },
    [],
  );

  const adoptAndFlush = React.useCallback(
    (format: NoteFormat, serialized: string) => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      formatRef.current = format;
      owned.loop.change(serialized);
      owned.loop.flush();
    },
    [boardId],
  );

  const switchFormat = React.useCallback(
    (format: NoteFormat, content: string) => {
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      formatRef.current = format;
      owned.loop.change(content);
      owned.loop.flush();
    },
    [boardId],
  );

  const markSaved = React.useCallback(() => {
    const at = Date.now();
    setStatus({ phase: "saved", at });
    setLastSavedAt(at);
  }, []);

  const retry = React.useCallback(() => {
    const owned = ownedRef.current;
    if (!owned || owned.boardId !== boardId) return;
    if (owned.loop.pendingDocument !== null) owned.loop.flush();
  }, [boardId]);

  const loop = React.useCallback((): NoteSaveLoop | null => {
    const owned = ownedRef.current;
    if (!owned || owned.boardId !== boardId) return null;
    return owned.loop;
  }, [boardId]);

  return {
    status,
    lastSavedAt,
    setSavedDocument,
    setSavedMarkdown,
    handleEditorChange,
    handleMarkdownChange,
    beginRemoteApplication,
    adoptAndFlush,
    switchFormat,
    markSaved,
    retry,
    loop,
  };
}
