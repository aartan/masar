import * as React from "react";

import type { BlockNoteEditor, PartialBlock } from "@blocknote/core";

import { api } from "@/lib/client-api";
import { normalizeNoteCodeLanguages } from "@/lib/note-code-block";
import {
  isWellFormedNoteDocument,
  parseNoteDocument,
} from "@/lib/note-document";
import {
  apiNoteImageCacheReader,
  hydrateNoteImages,
} from "@/lib/note-image-hydration";
import { shouldApplyRemoteDocument } from "@/lib/note-sync-guards";
import type { NoteAutosave } from "@/lib/use-note-autosave";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import type { NoteDocument, NoteFormat } from "@/lib/types";

/**
 * Applies remote note content after a desktop sync cycle finishes, for both
 * authoring formats.
 *
 * A remote update is only applied while the editor has no pending or
 * in-flight local edits, so local work is never replaced (see
 * {@link shouldApplyRemoteDocument}). Stale responses are discarded through
 * a generation counter, and the applied content is marked as a remote echo
 * so the autosave never mistakes it for a user edit.
 *
 * A remote format switch (another device enabled or disabled Markdown mode)
 * is adopted only when nothing is pending locally; the callbacks hand the
 * remote content to the note surface.
 */

export function useNoteSync({
  boardId,
  format,
  editor,
  autosave,
  onApplyMarkdown,
  onApplyRemoteRich,
}: {
  boardId: string;
  format: NoteFormat;
  editor: BlockNoteEditor | null;
  autosave: NoteAutosave;
  /** Replace the markdown surface source with the remote source. */
  onApplyMarkdown: (source: string) => void;
  /** Replace the rich surface with the remote BlockNote document. */
  onApplyRemoteRich: (document: string) => void;
}) {
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Latest board id, so stale responses never apply to a newer board. */
  const boardIdRef = React.useRef(boardId);
  boardIdRef.current = boardId;

  /** Discards responses from sync refreshes superseded by a newer one. */
  const generationRef = React.useRef(0);

  const refreshFromSync = React.useCallback(async () => {
    const loop = autosave.loop();
    if (!loop || loop.pendingDocument !== null || loop.saving) return;

    const generation = ++generationRef.current;
    try {
      const result = await api<{ document: NoteDocument }>(
        `/api/boards/${boardId}/document`,
      );
      if (
        generation !== generationRef.current ||
        !mountedRef.current ||
        boardIdRef.current !== boardId
      ) {
        return;
      }

      const remote = result.document;
      const remoteFormat: NoteFormat =
        remote.format === "markdown" ? "markdown" : "rich";
      const remoteUpdatedAt = remote.updatedAt ?? null;
      const remoteMarkdown = remote.markdown ?? "";

      const stale = () =>
        generation !== generationRef.current ||
        !mountedRef.current ||
        boardIdRef.current !== boardId ||
        loop.pendingDocument !== null ||
        loop.saving;

      if (format === "markdown") {
        if (remoteFormat === "markdown") {
          if (
            !shouldApplyRemoteDocument({
              pendingDocument: null,
              saving: false,
              remote: remoteMarkdown,
              lastSavedDocument: loop.lastSavedDocument,
              boardId,
              remoteUpdatedAt,
              savedUpdatedAt: loop.savedUpdatedAt,
              isEquivalent: (a, b) => a === b,
            })
          ) {
            return;
          }
          if (stale()) return;
          autosave.setSavedMarkdown(remoteMarkdown, remoteUpdatedAt);
          autosave.beginRemoteApplication("markdown", remoteMarkdown);
          autosave.markSaved();
          onApplyMarkdown(remoteMarkdown);
          return;
        }
        // Another device switched this note back to rich text.
        const remoteDocument = remote.document || "[]";
        if (!isWellFormedNoteDocument(remoteDocument)) return;
        if (stale()) return;
        autosave.setSavedDocument(remoteDocument, remoteUpdatedAt);
        autosave.beginRemoteApplication("rich", remoteDocument);
        autosave.markSaved();
        onApplyRemoteRich(remoteDocument);
        return;
      }

      // Rich mode.
      if (remoteFormat === "markdown") {
        // Another device enabled Markdown mode on this note.
        if (stale()) return;
        autosave.setSavedMarkdown(remoteMarkdown, remoteUpdatedAt);
        autosave.beginRemoteApplication("markdown", remoteMarkdown);
        autosave.markSaved();
        onApplyMarkdown(remoteMarkdown);
        return;
      }

      if (!editor) return;
      const remoteDocument = remote.document || "[]";
      if (
        !shouldApplyRemoteDocument({
          pendingDocument: loop.pendingDocument,
          saving: loop.saving,
          remote: remoteDocument,
          lastSavedDocument: loop.lastSavedDocument,
          boardId,
          remoteUpdatedAt,
          savedUpdatedAt: loop.savedUpdatedAt,
        })
      ) {
        return;
      }

      const hydrated = await hydrateNoteImages(
        boardId,
        remoteDocument,
        apiNoteImageCacheReader,
      );
      // A local edit may have started while the content was loading, or the
      // board changed underneath the refresh.
      if (
        generation !== generationRef.current ||
        !mountedRef.current ||
        boardIdRef.current !== boardId ||
        loop.pendingDocument !== null ||
        loop.saving
      ) {
        return;
      }

      autosave.setSavedDocument(remoteDocument, remoteUpdatedAt);
      editor.replaceBlocks(
        editor.document,
        normalizeNoteCodeLanguages(
          parseNoteDocument(hydrated.document) ?? [],
        ) as unknown as PartialBlock[],
      );
      // Mark the applied content as a remote echo so the change event it
      // produces is never treated as a user edit, and confirm the fresh
      // state to the save indicator.
      autosave.beginRemoteApplication("rich", JSON.stringify(editor.document));
      autosave.markSaved();
    } catch {
      /* Keep the current content if a background refresh fails. */
    }
  }, [autosave, boardId, editor, format, onApplyMarkdown, onApplyRemoteRich]);

  useOnSyncComplete(() => {
    void refreshFromSync();
  });
}
