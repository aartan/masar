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
 * The note's format is read through a ref at save time, so one loop persists
 * both formats without writing one into the other's column. Remote content is
 * told apart from user edits by content, not timers: the first change that
 * exactly matches what {@link beginRemoteApplication} recorded is its echo.
 */
export interface NoteAutosave {
  status: NoteSaveStatus;
  lastSavedAt: number | null;
  /** No-op while the loop for `boardId` is not constructed yet or was abandoned. */
  setSavedDocument(document: string, updatedAt?: string | null): void;
  setSavedMarkdown(markdown: string, updatedAt?: string | null): void;
  handleEditorChange(editor: BlockNoteEditor): void;
  handleMarkdownChange(source: string): void;
  beginRemoteApplication(format: NoteFormat, serialized: string): void;
  /** Continues an interrupted save adopted from the pending registry. */
  adoptAndFlush(format: NoteFormat, serialized: string): void;
  switchFormat(format: NoteFormat, content: string): void;
  markSaved(): void;
  retry(): void;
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
  const markerRef = React.useRef<RemoteEchoMarker | null>(null);
  const boardIdRef = React.useRef(boardId);
  boardIdRef.current = boardId;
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

  // On a board change the cleanup hands unsaved work to a fire-and-forget
  // save for the previous board and disposes the old loop.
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

  const recordChange = React.useCallback(
    (format: NoteFormat, serialized: string) => {
      if (readOnly) return;
      const owned = ownedRef.current;
      if (!owned || owned.boardId !== boardId) return;
      const loop = owned.loop;
      formatRef.current = format;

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
          // E.g. an undo back to the saved state; don't leave the indicator
          // stuck at "Unsaved changes".
          setStatus((current) =>
            current.phase === "saved"
              ? current
              : { phase: "saved", at: Date.now() },
          );
        }
        return;
      }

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
