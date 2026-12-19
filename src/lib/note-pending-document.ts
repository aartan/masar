/**
 * In-memory registry of the newest unsaved note content per board.
 *
 * Navigating away from a note unmounts its component, and with it the save
 * loop that held the latest serialized state. When a document save is still
 * in flight, the persisted document may lag behind the editor. The registry
 * hands the unsaved content to the next mount of the same board so no work
 * disappears just because the user switched spaces — the same handoff the
 * whiteboard pending-scene registry provides.
 *
 * Entries remember the note's authoring format alongside the serialized
 * content, so a pending markdown source is never mistaken for a BlockNote
 * document (or vice versa) when the next mount adopts it.
 *
 * Entries are cleared when a save confirms the content (see the save loop's
 * `saved` status) or when the editor returns to the persisted state.
 */

import type { NoteFormat } from "@/lib/types";

export interface PendingNoteContent {
  format: NoteFormat;
  content: string;
}

const pendingContent = new Map<string, PendingNoteContent>();

/** Remember the board's current unsaved state. */
export function rememberPendingDocument(
  boardId: string,
  format: NoteFormat,
  content: string,
): void {
  pendingContent.set(boardId, { format, content });
}

/** Drop the board's unsaved state (it has been persisted). */
export function forgetPendingDocument(boardId: string): void {
  pendingContent.delete(boardId);
}

/**
 * The unsaved content for a board, or null when none exists or it already
 * matches the persisted content. A stale entry is cleared before returning.
 */
export function takePendingDocument(
  boardId: string,
  persistedContent: string,
): PendingNoteContent | null {
  const pending = pendingContent.get(boardId);
  if (pending === undefined) return null;
  if (pending.content === persistedContent) {
    pendingContent.delete(boardId);
    return null;
  }
  return pending;
}

/** For tests: whether any unsaved documents are currently registered. */
export function pendingDocumentCount(): number {
  return pendingContent.size;
}

/** For tests: reset the registry between cases. */
export function resetPendingDocuments(): void {
  pendingContent.clear();
}
