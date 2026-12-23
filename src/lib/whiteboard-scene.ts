/**
 * Persisted scenes keep a `masar://<imageId>` reference in each file's
 * `dataURL`; the renderer swaps in real data URLs on load and back on save.
 * The free workspace never externalises images, so it keeps data URLs.
 */

export const IMAGE_REFERENCE_PREFIX = "masar://";

export interface SceneFileRecord {
  [key: string]: unknown;
  dataURL?: unknown;
}

export interface SceneDocument {
  root: Record<string, unknown>;
  files: Record<string, SceneFileRecord>;
}

export interface WhiteboardSceneSnapshot {
  elements: readonly unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

export function imageReference(imageId: string): string {
  return `${IMAGE_REFERENCE_PREFIX}${imageId}`;
}

export function imageReferenceId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value.startsWith(IMAGE_REFERENCE_PREFIX)) return null;
  const id = value.slice(IMAGE_REFERENCE_PREFIX.length).trim();
  return id.length > 0 ? id : null;
}

/** Null for malformed JSON, so callers store the opaque string instead of failing a save. */
export function parseSceneDocument(raw: string): SceneDocument | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const root = parsed as Record<string, unknown>;
  const files: Record<string, SceneFileRecord> = {};
  const rawFiles = root.files;
  if (rawFiles && typeof rawFiles === "object" && !Array.isArray(rawFiles)) {
    for (const [fileId, value] of Object.entries(rawFiles)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        files[fileId] = value as SceneFileRecord;
      }
    }
  }
  return { root, files };
}

export function collectSceneImageIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const document = parseSceneDocument(raw);
  if (!document) return [];
  const ids = new Set<string>();
  for (const file of Object.values(document.files)) {
    const id = imageReferenceId(file.dataURL);
    if (id) ids.add(id);
  }
  return [...ids];
}

/** File ids used by image elements that are still part of the canvas. */
export function referencedFileIds(elements: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const candidate = element as { fileId?: unknown; isDeleted?: unknown };
    if (candidate.isDeleted === true) continue;
    if (typeof candidate.fileId === "string" && candidate.fileId.length > 0) {
      ids.add(candidate.fileId);
    }
  }
  return ids;
}

export interface SceneBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const LINEAR_ELEMENT_TYPES = new Set(["arrow", "line", "draw", "freedraw"]);

function rotatePoint(
  x: number,
  y: number,
  centerX: number,
  centerY: number,
  angle: number,
): [number, number] {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - centerX;
  const dy = y - centerY;
  return [centerX + dx * cos - dy * sin, centerY + dx * sin + dy * cos];
}

/**
 * Visual bounding box of raw scene elements, matching the geometry Excalidraw
 * restores: linear elements are bounded by their points, rotated shapes by
 * their rotated corners. Returns null when no element is visible.
 */
export function sceneContentBounds(elements: readonly unknown[]): SceneBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const candidate = element as Record<string, unknown>;
    if (candidate.isDeleted === true) continue;
    const x = candidate.x;
    const y = candidate.y;
    if (typeof x !== "number" || typeof y !== "number") continue;

    const type = candidate.type;
    if (typeof type === "string" && LINEAR_ELEMENT_TYPES.has(type)) {
      let bounded = false;
      if (Array.isArray(candidate.points)) {
        for (const point of candidate.points) {
          if (!Array.isArray(point)) continue;
          const [pointX, pointY] = point;
          if (typeof pointX === "number" && typeof pointY === "number") {
            include(x + pointX, y + pointY);
            bounded = true;
          }
        }
      }
      // Older scenes may store a linear element without points.
      if (!bounded) {
        const width = candidate.width;
        const height = candidate.height;
        if (typeof width === "number" && typeof height === "number") {
          include(x, y);
          include(x + width, y + height);
        }
      }
      continue;
    }

    const width = candidate.width;
    const height = candidate.height;
    if (typeof width !== "number" || typeof height !== "number") continue;
    const angle = typeof candidate.angle === "number" ? candidate.angle : 0;
    if (angle === 0) {
      include(x, y);
      include(x + width, y + height);
    } else {
      const centerX = x + width / 2;
      const centerY = y + height / 2;
      for (const [cornerX, cornerY] of [
        [x, y],
        [x + width, y],
        [x + width, y + height],
        [x, y + height],
      ] as const) {
        const [rotatedX, rotatedY] = rotatePoint(cornerX, cornerY, centerX, centerY, angle);
        include(rotatedX, rotatedY);
      }
    }
  }

  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * Scroll position that centers `bounds` in a viewport. `zoom` falls back to 1
 * when it is not a positive number.
 */
export function centerSceneScroll(
  bounds: SceneBounds,
  viewport: { width: number; height: number },
  zoom: number,
): { scrollX: number; scrollY: number } {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    scrollX: viewport.width / 2 / z - (bounds.minX + bounds.maxX) / 2,
    scrollY: viewport.height / 2 / z - (bounds.minY + bounds.maxY) / 2,
  };
}

/** Share of the viewport the fitted content is allowed to occupy. */
const FIT_VIEWPORT_FACTOR = 0.9;

/**
 * Zoom that fits `bounds` inside the viewport, never exceeding the passed
 * `zoom` (so small content never zooms in). Falls back to the passed zoom when
 * the bounds or viewport are degenerate.
 */
export function fitSceneZoom(
  bounds: SceneBounds,
  viewport: { width: number; height: number },
  zoom: number,
): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const contentWidth = bounds.maxX - bounds.minX;
  const contentHeight = bounds.maxY - bounds.minY;
  if (contentWidth <= 0 || contentHeight <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return z;
  }
  const fit = Math.min(viewport.width / contentWidth, viewport.height / contentHeight);
  return Math.min(z, fit * FIT_VIEWPORT_FACTOR);
}

/** Remote appState must never move the local viewport; strip the view fields. */
export function withoutViewportAppState(
  appState: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!appState || typeof appState !== "object") return {};
  const { scrollX: _scrollX, scrollY: _scrollY, zoom: _zoom, ...rest } = appState;
  return rest;
}

function markerForFile(
  file: Record<string, unknown>,
  externalImages: ReadonlyMap<string, string>,
  fileId: string,
): Record<string, unknown> {
  const imageId = externalImages.get(fileId);
  if (!imageId || typeof file.dataURL !== "string") return file;
  return { ...file, dataURL: imageReference(imageId) };
}

/**
 * Files no live element references are dropped, which is how deleted images
 * become eligible for R2 cleanup.
 */
export function serializeWhiteboardScene(
  snapshot: WhiteboardSceneSnapshot,
  externalImages: ReadonlyMap<string, string>,
): string {
  const { collaborators: _collaborators, ...appState } = snapshot.appState;
  const usedFiles = referencedFileIds(snapshot.elements);
  const files: Record<string, unknown> = {};
  for (const [fileId, value] of Object.entries(snapshot.files)) {
    if (!usedFiles.has(fileId)) continue;
    if (!value || typeof value !== "object") continue;
    files[fileId] = markerForFile(value as Record<string, unknown>, externalImages, fileId);
  }
  return JSON.stringify({
    elements: snapshot.elements,
    appState,
    files,
  });
}

export function fileIdsWithEmbeddedImages(
  raw: string,
  references: ReadonlyMap<string, string> = new Map(),
): string[] {
  const document = parseSceneDocument(raw);
  if (!document) return [];
  const ids: string[] = [];
  for (const [fileId, file] of Object.entries(document.files)) {
    if (references.has(fileId)) continue;
    if (typeof file.dataURL === "string" && file.dataURL.startsWith("data:")) {
      ids.push(fileId);
    }
  }
  return ids;
}

export function sceneImageReferences(raw: string): Map<string, string> {
  const references = new Map<string, string>();
  const document = parseSceneDocument(raw);
  if (!document) return references;
  for (const [fileId, file] of Object.entries(document.files)) {
    const id = imageReferenceId(file.dataURL);
    if (id) references.set(fileId, id);
  }
  return references;
}

/**
 * Ignores how files reference their images: `masar://` ids differ when an
 * image is uploaded twice, and a file may be embedded in one scene but a
 * reference in the other. Excalidraw file ids are content hashes, so the same
 * id means the same bytes.
 */
export function sameSceneContent(a: string, b: string): boolean {
  if (a === b) return true;
  const docA = parseSceneDocument(a);
  const docB = parseSceneDocument(b);
  if (!docA || !docB) return false;

  const filesA = docA.files;
  const filesB = docB.files;
  const keysA = Object.keys(filesA);
  const keysB = Object.keys(filesB);
  if (keysA.length !== keysB.length) return false;
  if (keysA.some((key) => !Object.prototype.hasOwnProperty.call(filesB, key))) {
    return false;
  }

  const normalizeFile = (file: SceneFileRecord): Record<string, unknown> => {
    const { dataURL: _dataURL, ...rest } = file;
    return { ...rest, dataURL: "_" };
  };

  for (const key of keysA) {
    if (
      JSON.stringify(normalizeFile(filesA[key]!)) !== JSON.stringify(normalizeFile(filesB[key]!))
    ) {
      return false;
    }
  }

  return (
    JSON.stringify(docA.root.elements) === JSON.stringify(docB.root.elements) &&
    JSON.stringify(docA.root.appState) === JSON.stringify(docB.root.appState)
  );
}
