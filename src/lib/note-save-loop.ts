import { ClientApiError, errorMessage } from "@/lib/client-api";

/**
 * Same single-in-flight contract as the whiteboard save loop. `boardId` is
 * captured at construction so queued work can never be written to another
 * board when the board prop swaps underneath the owning component.
 * `dispose()` stops status emissions and flushes, but lets an in-flight drain
 * finish persisting its queued document so board-switch handoffs lose nothing.
 */
export type NoteSaveStatus =
  | { phase: "idle" }
  | { phase: "unsaved" }
  | { phase: "saving" }
  | { phase: "saved"; at: number }
  | { phase: "error"; message: string }
  | { phase: "too_large" };

export interface NoteSaveResult {
  document: string;
  updatedAt: string | null;
}

export interface NoteSaveLoopOptions {
  boardId: string;
  save(boardId: string, serialized: string): Promise<NoteSaveResult>;
  onStatus(status: NoteSaveStatus): void;
  /**
   * Lets a document that differs only in how images are served (cache URL vs
   * canonical reference) count as already saved. Defaults to `===`.
   */
  isEquivalent?(a: string, b: string): boolean;
  now?: () => number;
}

export class NoteSaveLoop {
  private readonly boardId: string;
  private lastSaved = "";
  private lastSavedUpdatedAt: string | null = null;
  private pending: string | null = null;
  private inFlight = false;
  private disposed = false;
  private readonly save: (boardId: string, serialized: string) => Promise<NoteSaveResult>;
  private readonly onStatus: (status: NoteSaveStatus) => void;
  private readonly isEquivalent: (a: string, b: string) => boolean;
  private readonly now: () => number;

  constructor(options: NoteSaveLoopOptions) {
    this.boardId = options.boardId;
    this.save = options.save;
    this.onStatus = options.onStatus;
    this.isEquivalent = options.isEquivalent ?? ((a, b) => a === b);
    this.now = options.now ?? (() => Date.now());
  }

  get lastSavedDocument(): string {
    return this.lastSaved;
  }

  get savedUpdatedAt(): string | null {
    return this.lastSavedUpdatedAt;
  }

  get pendingDocument(): string | null {
    return this.pending;
  }

  get saving(): boolean {
    return this.inFlight;
  }

  setSavedDocument(document: string, updatedAt: string | null = null): void {
    this.lastSaved = document;
    this.lastSavedUpdatedAt = updatedAt;
  }

  isContentSaved(serialized: string): boolean {
    return this.isEquivalent(serialized, this.lastSaved);
  }

  /**
   * A state matching the stored document is still queued while a save is in
   * flight, because that save may be about to store older content. Changes
   * after dispose come from a stale editor and are ignored.
   */
  change(serialized: string): void {
    if (this.disposed) return;
    if (this.isEquivalent(serialized, this.lastSaved)) {
      this.pending = this.inFlight ? serialized : null;
      return;
    }
    this.pending = serialized;
  }

  flush(): void {
    if (this.disposed) return;
    void this.drain();
  }

  dispose(): void {
    this.disposed = true;
  }

  private emit(status: NoteSaveStatus): void {
    if (this.disposed) return;
    this.onStatus(status);
  }

  private async drain(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      for (;;) {
        const serialized = this.pending;
        if (serialized === null) break;
        if (this.isEquivalent(serialized, this.lastSaved)) {
          this.pending = null;
          this.emit({ phase: "saved", at: this.now() });
          break;
        }
        this.emit({ phase: "saving" });
        try {
          const saved = await this.save(this.boardId, serialized);
          this.lastSaved = saved.document;
          this.lastSavedUpdatedAt = saved.updatedAt;
          if (this.pending === serialized) this.pending = null;
          if (this.pending === null) {
            this.emit({ phase: "saved", at: this.now() });
          }
        } catch (error) {
          if (error instanceof ClientApiError && error.status === 413) {
            this.emit({ phase: "too_large" });
          } else {
            this.emit({ phase: "error", message: errorMessage(error) });
          }
          return;
        }
      }
    } finally {
      this.inFlight = false;
    }
  }
}
