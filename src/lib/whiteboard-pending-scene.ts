import { sameSceneContent } from "@/lib/whiteboard-scene";

/**
 * Unmounting a whiteboard drops its save loop, so while a save is in flight
 * (images uploading to R2) the persisted scene can lag behind the canvas. This
 * registry hands the unsaved scene to the next mount of the same board.
 */

const pendingScenes = new Map<string, string>();

export function rememberPendingScene(boardId: string, scene: string): void {
  pendingScenes.set(boardId, scene);
}

export function forgetPendingScene(boardId: string): void {
  pendingScenes.delete(boardId);
}

export function takePendingScene(
  boardId: string,
  persistedScene: string,
): string | null {
  const pending = pendingScenes.get(boardId);
  if (pending === undefined) return null;
  if (pending === persistedScene || sameSceneContent(pending, persistedScene)) {
    pendingScenes.delete(boardId);
    return null;
  }
  return pending;
}

/** For tests. */
export function pendingSceneCount(): number {
  return pendingScenes.size;
}

/** For tests. */
export function resetPendingScenes(): void {
  pendingScenes.clear();
}
