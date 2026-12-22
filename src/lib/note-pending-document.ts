/**
 * Unmounting a note drops its save loop, so while a save is in flight the
 * persisted document can lag behind the editor. This registry hands the
 * unsaved content (with its format, so markdown is never adopted as rich) to
 * the next mount of the same board.
 */

import type { NoteFormat } from "@/lib/types";

export interface PendingNoteContent {
  format: NoteFormat;
  content: string;
}

const pendingContent = new Map<string, PendingNoteContent>();

export function rememberPendingDocument(
  boardId: string,
  format: NoteFormat,
  content: string,
): void {
  pendingContent.set(boardId, { format, content });
}

export function forgetPendingDocument(boardId: string): void {
  pendingContent.delete(boardId);
}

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

/** For tests. */
export function pendingDocumentCount(): number {
  return pendingContent.size;
}

/** For tests. */
export function resetPendingDocuments(): void {
  pendingContent.clear();
}
