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
 * Prefers unsaved work from a previous mount. Malformed persisted rich
 * documents are never handed to the editor: it would save an empty note over
 * the damaged content and destroy whatever could still be recovered.
 */

export type NoteDocumentState =
  | { status: "loading" }
  | {
      status: "ready";
      /** Guards stale loads. */
      boardId: string;
      format: NoteFormat;
      /** Image URLs resolved to the local cache where a copy exists. */
      hydratedDocument: string;
      markdown: string | null;
      persistedDocument: string;
      updatedAt: string | null;
      /** Adopted from a previous mount; the caller queues it for saving. */
      adoptedPending: PendingNoteContent | null;
    }
  | { status: "malformed"; raw: string }
  | { status: "error"; message: string };

export interface NoteDocumentLoad {
  state: NoteDocumentState;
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

        // An unsaved format switch is the newest state, so the pending format
        // wins over the persisted row.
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
