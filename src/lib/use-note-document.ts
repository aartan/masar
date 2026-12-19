import * as React from "react";

import { api, errorMessage } from "@/lib/client-api";
import { isWellFormedNoteDocument, parseNoteDocument } from "@/lib/note-document";
import {
  apiNoteImageCacheReader,
  hydrateNoteImages,
} from "@/lib/note-image-hydration";
import {
  forgetPendingDocument,
  takePendingDocument,
  type PendingNoteContent,
} from "@/lib/note-pending-document";
import type { NoteDocument, NoteFormat } from "@/lib/types";

/**
 * Loads a note's persisted content for the editor, in either format.
 *
 * The loader prefers unsaved work from a previous mount (the user navigated
 * away while a save was still in flight, so the persisted content can lag
 * behind the editor). A pending markdown source is always adoptable — raw
 * markdown is text, never malformed — while pending rich documents must
 * parse as a block array. Malformed persisted rich documents are never
 * handed to the editor: an editor initialised from them would save an empty
 * note over the damaged content, silently destroying whatever could still be
 * recovered. Notes in markdown mode keep their raw source as the source of
 * truth, so a damaged rich document never blocks them.
 */

export type NoteDocumentState =
  | { status: "loading" }
  | {
      status: "ready";
      /** The board this content was loaded for (guards stale loads). */
      boardId: string;
      /** The note's authoring format. */
      format: NoteFormat;
      /**
       * The rich document as the editor should render it: image URLs
       * resolved to the local cache where a cached copy exists.
       */
      hydratedDocument: string;
      /** The stored markdown source, when the note is in markdown mode. */
      markdown: string | null;
      /** The persisted rich document as stored (canonical image URLs). */
      persistedDocument: string;
      /** The persisted row's `updatedAt`, when the API reported one. */
      updatedAt: string | null;
      /**
       * The raw unsaved content adopted from a previous mount, when one
       * existed and differed from the persisted content. The caller queues
       * it for saving so the interrupted save reaches the database.
       */
      adoptedPending: PendingNoteContent | null;
    }
  | { status: "malformed"; raw: string }
  | { status: "error"; message: string };

export interface NoteDocumentLoad {
  state: NoteDocumentState;
  /** Reload the persisted content (also used for error retries). */
  retry(): void;
}

const EMPTY_DOCUMENT = "[]";

export function useNoteDocument(boardId: string): NoteDocumentLoad {
  const [state, setState] = React.useState<NoteDocumentState>({
    status: "loading",
  });
  const [attempt, setAttempt] = React.useState(0);
  const [loadedBoardId, setLoadedBoardId] = React.useState(boardId);

  // Reset synchronously during render when the board changes so no render
  // can observe a content that belongs to a different board.
  if (loadedBoardId !== boardId) {
    setLoadedBoardId(boardId);
    setState({ status: "loading" });
  }

  const retry = React.useCallback(() => {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);

  React.useEffect(() => {
    let active = true;
    void api<{ document: NoteDocument }>(`/api/boards/${boardId}/document`)
      .then(async (result) => {
        if (!active) return;
        const raw = result.document.document || EMPTY_DOCUMENT;
        const markdown = result.document.markdown ?? null;
        const updatedAt = result.document.updatedAt ?? null;

        // Prefer unsaved work from a previous mount. A pending rich document
        // that itself cannot be parsed is discarded: it cannot have come from
        // the editor in that state, and the persisted document is the safer
        // base. A pending markdown source is always adoptable.
        const storedFormat: NoteFormat =
          result.document.format === "markdown" ? "markdown" : "rich";
        const persistedForPending =
          storedFormat === "markdown" ? markdown ?? "" : raw;
        const pending = takePendingDocument(boardId, persistedForPending);
        const usablePending =
          pending !== null &&
          (pending.format === "markdown" ||
            parseNoteDocument(pending.content) !== null)
            ? pending
            : null;
        if (pending !== null && usablePending === null) {
          // A pending content that cannot be parsed can never have come from
          // the editor; drop it so it does not shadow future loads.
          forgetPendingDocument(boardId);
        }

        // An unsaved format switch is the newest content state: when the
        // pending format differs from the persisted row (the switch save had
        // not landed before the previous mount went away), the pending
        // format wins.
        const format: NoteFormat =
          usablePending?.format ?? storedFormat;

        // A damaged rich document only blocks rich notes: a markdown note's
        // source is its own text and stays readable.
        if (
          format === "rich" &&
          usablePending === null &&
          !isWellFormedNoteDocument(raw)
        ) {
          setState({ status: "malformed", raw });
          return;
        }

        if (format === "markdown") {
          if (!active) return;
          setState({
            status: "ready",
            boardId,
            format,
            hydratedDocument: raw,
            markdown: usablePending?.content ?? markdown,
            persistedDocument: raw,
            updatedAt,
            adoptedPending: usablePending,
          });
          return;
        }

        const hydrated = await hydrateNoteImages(
          boardId,
          usablePending?.content ?? raw,
          apiNoteImageCacheReader,
        );
        if (!active) return;
        setState({
          status: "ready",
          boardId,
          format,
          hydratedDocument: hydrated.document,
          markdown: null,
          persistedDocument: raw,
          updatedAt,
          adoptedPending: usablePending,
        });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({ status: "error", message: errorMessage(error) });
        }
      });
    return () => {
      active = false;
    };
  }, [boardId, attempt]);

  return { state, retry };
}
