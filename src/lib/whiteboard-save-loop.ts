import { ClientApiError, errorMessage } from "@/lib/client-api";
import { sameSceneContent } from "@/lib/whiteboard-scene";

/**
 * Premium scene saves upload images to R2 and can take seconds, so saves must
 * never overlap: overlapping PUTs can commit out of order and update the
 * canonical scene with stale content. The loop keeps at most one request in
 * flight and always queues the newest state, draining again after each save.
 */
export type WhiteboardSaveStatus =
  | { phase: "idle" }
  | { phase: "unsaved" }
  | { phase: "saving" }
  | { phase: "saved"; at: number }
  | { phase: "error"; message: string }
  | { phase: "too_large" };

export interface WhiteboardSaveLoopOptions {
  /**
   * Persist one serialized scene and resolve with the canonical scene the
   * server stored (it may replace embedded images with `masar://`
   * references).
   */
  save(serialized: string): Promise<string>;
  onStatus(status: WhiteboardSaveStatus): void;
  now?: () => number;
}

export class WhiteboardSaveLoop {
  private lastSaved = "";
  private pending: string | null = null;
  private inFlight = false;
  private forceNext = false;
  private readonly save: (serialized: string) => Promise<string>;
  private readonly onStatus: (status: WhiteboardSaveStatus) => void;
  private readonly now: () => number;

  constructor(options: WhiteboardSaveLoopOptions) {
    this.save = options.save;
    this.onStatus = options.onStatus;
    this.now = options.now ?? (() => Date.now());
  }

  get lastSavedScene(): string {
    return this.lastSaved;
  }

  get pendingScene(): string | null {
    return this.pending;
  }

  get saving(): boolean {
    return this.inFlight;
  }

  setSavedScene(scene: string): void {
    this.lastSaved = scene;
  }

  isContentSaved(serialized: string): boolean {
    return (
      serialized === this.lastSaved ||
      sameSceneContent(serialized, this.lastSaved)
    );
  }

  /**
   * A state matching the stored scene is still queued while a save is in
   * flight, because that save may be about to store older content.
   */
  change(serialized: string, options: { force?: boolean } = {}): void {
    if (options.force) {
      // Retries cloud externalisation of images persisted as embedded data;
      // content equivalence would otherwise skip the save.
      this.pending = serialized;
      this.forceNext = true;
      return;
    }
    if (serialized === this.lastSaved) {
      this.pending = this.inFlight ? serialized : null;
      return;
    }
    if (!this.inFlight && sameSceneContent(serialized, this.lastSaved)) {
      this.pending = null;
      return;
    }
    this.pending = serialized;
  }

  flush(): void {
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      for (;;) {
        const serialized = this.pending;
        if (serialized === null) {
          this.forceNext = false;
          break;
        }
        if (
          !this.forceNext &&
          (serialized === this.lastSaved ||
            sameSceneContent(serialized, this.lastSaved))
        ) {
          // Only image references differ; re-saving would loop forever.
          this.pending = null;
          this.onStatus({ phase: "saved", at: this.now() });
          break;
        }
        this.forceNext = false;
        this.onStatus({ phase: "saving" });
        try {
          const saved = await this.save(serialized);
          // The server may have replaced embedded images with references.
          this.lastSaved = saved;
          if (this.pending === serialized) this.pending = null;
          if (this.pending === null) {
            this.onStatus({ phase: "saved", at: this.now() });
          }
        } catch (error) {
          if (error instanceof ClientApiError && error.status === 413) {
            this.onStatus({ phase: "too_large" });
          } else {
            this.onStatus({ phase: "error", message: errorMessage(error) });
          }
          return;
        }
      }
    } finally {
      this.inFlight = false;
    }
  }
}
