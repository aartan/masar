/**
 * Persisted documents keep `/api/images/<imageId>` URLs in image blocks; the
 * renderer swaps in local-cache URLs. The free workspace never uploads, so
 * its documents keep embedded data URLs.
 */

export const NOTE_IMAGE_URL_PREFIX = "/api/images/";

export interface NoteBlockRecord {
  [key: string]: unknown;
  type?: unknown;
  props?: unknown;
  content?: unknown;
  children?: unknown;
}

/** Null for malformed JSON, so callers store the opaque string instead of failing a save. */
export function parseNoteDocument(raw: string): NoteBlockRecord[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.filter(
    (block): block is NoteBlockRecord =>
      Boolean(block) && typeof block === "object",
  );
}

/** Callers must not let an editor overwrite a malformed document with an empty note. */
export function isWellFormedNoteDocument(
  raw: string | null | undefined,
): boolean {
  if (!raw) return true;
  if (raw.trim() === "") return true;
  return parseNoteDocument(raw) !== null;
}

const NOTE_IMAGE_CACHE_URL_PATTERN =
  /^\/api\/boards\/[^/]+\/images\/([^/]+)\/cache$/;

export function noteImageUrlId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.startsWith(NOTE_IMAGE_URL_PREFIX)) {
    const id = value.slice(NOTE_IMAGE_URL_PREFIX.length).trim();
    return id.length > 0 ? id : null;
  }
  const cacheMatch = NOTE_IMAGE_CACHE_URL_PATTERN.exec(value);
  if (cacheMatch) {
    const id = decodeURIComponent(cacheMatch[1] ?? "");
    return id.length > 0 ? id : null;
  }
  return null;
}

interface NoteBlockTraversal {
  imageIds: Set<string>;
  liveUrls: Set<string>;
}

function walkBlock(block: NoteBlockRecord, state: NoteBlockTraversal): void {
  const url = block.props && typeof block.props === "object"
    ? (block.props as Record<string, unknown>).url
    : undefined;
  if (block.type === "image" && typeof url === "string") {
    state.liveUrls.add(url);
    const id = noteImageUrlId(url);
    if (id) state.imageIds.add(id);
  }
  for (const nested of [block.content, block.children]) {
    if (!Array.isArray(nested)) continue;
    for (const child of nested) {
      if (child && typeof child === "object" && !Array.isArray(child)) {
        walkBlock(child as NoteBlockRecord, state);
      }
    }
  }
}

/** Doubles as the live-file-id set for cache pruning (the cache is keyed by image id). */
export function collectNoteImageIds(
  raw: string | null | undefined,
): string[] {
  if (!raw) return [];
  const blocks = parseNoteDocument(raw);
  if (!blocks) return [];
  const state: NoteBlockTraversal = { imageIds: new Set(), liveUrls: new Set() };
  for (const block of blocks) walkBlock(block, state);
  return [...state.imageIds];
}

/** Cache pruning and R2 cleanup must consult this alongside {@link collectNoteImageIds}. */
export function collectNoteMarkdownImageIds(
  markdown: string | null | undefined,
): string[] {
  if (!markdown) return [];
  const ids = new Set<string>();
  const imagePattern = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;
  while ((match = imagePattern.exec(markdown)) !== null) {
    const id = noteImageUrlId(match[1]);
    if (id) ids.add(id);
  }
  return [...ids];
}

export function noteImageCacheUrl(boardId: string, imageId: string): string {
  return `/api/boards/${boardId}/images/${encodeURIComponent(imageId)}/cache`;
}

/** `mapper` returns the replacement URL, or null to keep the current one. */
export function rewriteNoteImageUrls(
  raw: string,
  boardId: string,
  mapper: (imageId: string | null) => string | null,
): string {
  // The save loop calls this on every keystroke; skip the JSON round-trip
  // for documents without image references.
  if (!raw.includes("/cache") && !raw.includes(NOTE_IMAGE_URL_PREFIX)) {
    return raw;
  }
  const blocks = parseNoteDocument(raw);
  if (!blocks) return raw;

  const rewrite = (block: NoteBlockRecord): NoteBlockRecord => {
    const props =
      block.props && typeof block.props === "object"
        ? (block.props as Record<string, unknown>)
        : null;
    let nextProps = props;
    if (block.type === "image" && props && typeof props.url === "string") {
      const replaced = mapper(noteImageUrlId(props.url));
      if (replaced !== null) {
        nextProps = { ...props, url: replaced };
      }
    }
    const rewriteNested = (nested: unknown): unknown =>
      Array.isArray(nested)
        ? nested.map((child) =>
            child && typeof child === "object" && !Array.isArray(child)
              ? rewrite(child as NoteBlockRecord)
              : child,
          )
        : nested;
    const content = rewriteNested(block.content);
    const children = rewriteNested(block.children);
    if (
      nextProps === props &&
      content === block.content &&
      children === block.children
    ) {
      return block;
    }
    return {
      ...block,
      ...(nextProps ? { props: nextProps } : {}),
      ...(block.content !== undefined ? { content } : {}),
      ...(block.children !== undefined ? { children } : {}),
    };
  };

  return JSON.stringify(blocks.map(rewrite));
}

/** The database and synced devices must only ever see canonical image URLs. */
export function canonicalizeNoteDocument(raw: string, boardId: string): string {
  if (!raw.includes("/cache")) return raw;
  return rewriteNoteImageUrls(raw, boardId, (imageId) =>
    imageId === null ? null : noteImageUrl(imageId),
  );
}

export function noteImageUrl(imageId: string): string {
  return `${NOTE_IMAGE_URL_PREFIX}${imageId}`;
}

/** Ignores whether images are served from the local cache or the canonical URL. */
export function noteDocumentsEquivalent(
  a: string,
  b: string,
  boardId: string,
): boolean {
  if (a === b) return true;
  return (
    canonicalizeNoteDocument(a, boardId) === canonicalizeNoteDocument(b, boardId)
  );
}

export interface NoteHeading {
  id: string;
  level: number;
  text: string;
}

function inlineText(node: unknown): string {
  if (!node || typeof node !== "object" || Array.isArray(node)) return "";
  const record = node as NoteBlockRecord;
  if (typeof record.text === "string") return record.text;
  const content = record.content;
  if (Array.isArray(content)) {
    return content.map((child) => inlineText(child)).join("");
  }
  return "";
}

/** Top-level headings only. */
export function collectNoteHeadings(
  raw: string | null | undefined,
): NoteHeading[] {
  if (!raw) return [];
  const blocks = parseNoteDocument(raw);
  if (!blocks) return [];

  const headings: NoteHeading[] = [];
  for (const block of blocks) {
    if (block.type !== "heading") continue;
    const props =
      block.props && typeof block.props === "object"
        ? (block.props as Record<string, unknown>)
        : null;
    const level =
      typeof props?.level === "number" && props.level >= 1 && props.level <= 6
        ? props.level
        : 1;
    const id =
      typeof block.id === "string" && block.id.length > 0
        ? block.id
        : `heading-${headings.length}`;
    const text = Array.isArray(block.content)
      ? block.content.map((child) => inlineText(child)).join("")
      : "";
    headings.push({ id, level, text: text.trim() });
  }
  return headings;
}
