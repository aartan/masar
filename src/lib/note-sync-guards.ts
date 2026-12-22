import { noteDocumentsEquivalent } from "@/lib/note-document";

export interface RemoteDocumentDecision {
  pendingDocument: string | null;
  saving: boolean;
  remote: string;
  lastSavedDocument: string;
  boardId: string;
  remoteUpdatedAt: string | null;
  savedUpdatedAt: string | null;
  /** Defaults to the rich document's image-aware equivalence. */
  isEquivalent?: (a: string, b: string, boardId: string) => boolean;
}

/**
 * Never replaces an editor with pending or in-flight local edits, and skips
 * content equivalent to the persisted one (such as our own save echoed back
 * by a sync cycle).
 */
export function shouldApplyRemoteDocument(input: RemoteDocumentDecision): boolean {
  if (input.pendingDocument !== null || input.saving) return false;
  if (
    input.remoteUpdatedAt !== null &&
    input.savedUpdatedAt === input.remoteUpdatedAt &&
    input.lastSavedDocument === input.remote
  ) {
    return false;
  }
  const isEquivalent =
    input.isEquivalent ??
    ((a, b, boardId) => noteDocumentsEquivalent(a, b, boardId));
  if (isEquivalent(input.remote, input.lastSavedDocument, input.boardId)) {
    return false;
  }
  return true;
}
