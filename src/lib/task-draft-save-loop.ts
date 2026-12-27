import { errorMessage } from "@/lib/client-api";
import type { NoteSaveStatus } from "@/lib/note-save-loop";

export type TaskDraftStatus = NoteSaveStatus;

export interface TaskDraftSaveLoopOptions {
  boardId: string;
  /**
   * Persists a normalized draft snapshot. `null` means the draft has no
   * meaningful content and the stored row should be removed.
   */
  save(boardId: string, snapshot: string | null): Promise<void>;
  onStatus(status: TaskDraftStatus): void;
  now?: () => number;
}

/**
 * Single-flight save loop for the New task dialog draft. At most one request
 * is in flight; edits made meanwhile collapse into the newest pending
 * snapshot. `pause` stops queued work and waits for the in-flight request so
 * publish/discard can safely delete the draft without a late save recreating
 * it. `dispose` only silences status updates and lets already-flushed work
 * finish saving.
 */
export class TaskDraftSaveLoop {
  private readonly boardId: string;
  private readonly saveFn: (boardId: string, snapshot: string | null) => Promise<void>;
  private readonly onStatus: (status: TaskDraftStatus) => void;
  private readonly now: () => number;
  private lastSaved: string | null = null;
  private pending: string | null = null;
  private hasPending = false;
  private inFlight: Promise<void> | null = null;
  private paused = false;
  private disposed = false;

  constructor(options: TaskDraftSaveLoopOptions) {
    this.boardId = options.boardId;
    this.saveFn = options.save;
    this.onStatus = options.onStatus;
    this.now = options.now ?? (() => Date.now());
  }

  get lastSavedSnapshot(): string | null {
    return this.lastSaved;
  }

  get pendingSnapshot(): string | null {
    return this.hasPending ? this.pending : null;
  }

  get hasPendingSnapshot(): boolean {
    return this.hasPending;
  }

  get saving(): boolean {
    return this.inFlight !== null;
  }

  setSavedSnapshot(snapshot: string | null): void {
    this.lastSaved = snapshot;
  }

  change(snapshot: string | null): void {
    if (this.paused || this.disposed) return;
    if (snapshot === this.lastSaved) {
      if (this.inFlight) {
        // The in-flight request may still write an older snapshot, so keep a
        // queued write that restores the stored value once it lands.
        this.pending = snapshot;
        this.hasPending = true;
      } else {
        const hadPending = this.hasPending;
        this.pending = null;
        this.hasPending = false;
        if (hadPending) this.emit({ phase: "saved", at: this.now() });
      }
      return;
    }
    this.pending = snapshot;
    this.hasPending = true;
    this.emit({ phase: "unsaved" });
  }

  flush(): void {
    if (this.paused || this.disposed) return;
    void this.drain();
  }

  /** Resolves after the current drain completes (including any failures). */
  flushAndWait(): Promise<void> {
    if (this.paused || this.disposed) return this.inFlight ?? Promise.resolve();
    return this.drain();
  }

  /** Cancels queued edits and waits for an in-flight save to settle. */
  async pause(): Promise<void> {
    this.paused = true;
    this.pending = null;
    this.hasPending = false;
    if (this.inFlight) await this.inFlight;
  }

  resume(): void {
    if (!this.disposed) this.paused = false;
  }

  dispose(): void {
    this.disposed = true;
  }

  private emit(status: TaskDraftStatus): void {
    if (this.disposed) return;
    this.onStatus(status);
  }

  private drain(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.paused || this.disposed) return Promise.resolve();
    if (!this.hasPending) return Promise.resolve();

    const run = (async () => {
      for (;;) {
        if (this.paused) break;
        if (!this.hasPending) break;
        const snapshot = this.pending;
        if (snapshot === this.lastSaved) {
          this.pending = null;
          this.hasPending = false;
          this.emit({ phase: "saved", at: this.now() });
          break;
        }
        this.emit({ phase: "saving" });
        try {
          await this.saveFn(this.boardId, snapshot);
        } catch (error) {
          if (!this.paused) {
            this.emit({ phase: "error", message: errorMessage(error) });
          }
          return;
        }
        this.lastSaved = snapshot;
        if (this.hasPending && this.pending === snapshot) {
          this.pending = null;
          this.hasPending = false;
        }
        if (this.paused) break;
        if (!this.hasPending) {
          this.emit({ phase: "saved", at: this.now() });
          break;
        }
      }
    })();
    const tracked = run.finally(() => {
      if (this.inFlight === tracked) this.inFlight = null;
    });
    this.inFlight = tracked;
    return tracked;
  }
}
