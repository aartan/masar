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
    files[fileId] = markerForFile(
      value as Record<string, unknown>,
      externalImages,
      fileId,
    );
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
      JSON.stringify(normalizeFile(filesA[key]!)) !==
      JSON.stringify(normalizeFile(filesB[key]!))
    ) {
      return false;
    }
  }

  return (
    JSON.stringify(docA.root.elements) ===
      JSON.stringify(docB.root.elements) &&
    JSON.stringify(docA.root.appState) === JSON.stringify(docB.root.appState)
  );
}
