import { noteDocumentsEquivalent } from "@/lib/note-document";

/**
 * Pure decision logic for applying a remote note content to the editor after
 * a sync cycle. Extracted so the guards stay testable without a running
 * editor. Content comparison defaults to the rich document's image-aware
 * equivalence; markdown sources compare as plain strings.
 */

export interface RemoteDocumentDecision {
  /** The newest local content that still needs persisting. */
  pendingDocument: string | null;
  /** Whether a local save is in flight. */
  saving: boolean;
  /** The content fetched from the API. */
  remote: string;
  /** The content the save loop currently considers persisted. */
  lastSavedDocument: string;
  /** The board the decision is made for. */
  boardId: string;
  /** The remote row's `updatedAt`, when reported. */
  remoteUpdatedAt: string | null;
  /** The `updatedAt` of the content the loop currently tracks. */
  savedUpdatedAt: string | null;
  /**
   * Content-aware equivalence. Rich documents compare image URLs regardless
   * of how they are served; markdown sources compare as plain strings.
   */
  isEquivalent?: (a: string, b: string, boardId: string) => boolean;
}

/**
 * True when the fetched remote content should replace the editor content.
 *
 * Never replaces an editor with pending or in-flight local edits, skips
 * refreshes whose revision already matches what the loop tracks, and skips
 * content that is content-equivalent to the persisted one (for example a
 * save we made ourselves that the sync cycle echoed back).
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
