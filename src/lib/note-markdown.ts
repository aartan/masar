/**
 * Markdown conversion for note content.
 *
 * Markdown mode is a non-destructive enhancement, not a content conversion:
 * the rich BlockNote document always stays stored and untouched, and this
 * module provides the pure serialization between the block JSON and the raw
 * markdown source the markdown surface edits. The source itself is the
 * source of truth while a note is in markdown mode — the functions here never
 * reformat it, they only convert at the explicit format switches.
 *
 * The serializer and parser are deliberately dependency-free and pure so the
 * whole round trip is unit-testable in Node without a DOM.
 *
 * Serialized markdown covers: ATX headings, paragraphs, bold/italic/strike,
 * inline code, links, bullet/numbered/task lists (nested), blockquotes,
 * fenced code blocks with a language, GFM tables (with cell alignment),
 * images and dividers. Everything else (text/highlight colors, underline,
 * alignment, column layouts, media blocks, collapsible sections) is reported
 * by {@link noteMarkdownLossLabels} so the UI can warn before a lossy switch.
 */

import type { NoteBlockRecord } from "@/lib/note-document";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "codeBlock",
  "table",
  "divider",
  "image",
  "video",
  "audio",
  "file",
  "toggleListItem",
  "column",
  "columnList",
]);

/** Block props as a record, or null when absent. */
function blockProps(block: NoteBlockRecord): Record<string, unknown> | null {
  return block.props && typeof block.props === "object" && !Array.isArray(block.props)
    ? (block.props as Record<string, unknown>)
    : null;
}

/** Child blocks stored in `children`, when present. */
function childBlocks(block: NoteBlockRecord): NoteBlockRecord[] {
  return Array.isArray(block.children)
    ? block.children.filter(
        (child): child is NoteBlockRecord =>
          Boolean(child) && typeof child === "object" && !Array.isArray(child),
      )
    : [];
}

/** Plain text of inline content, joined recursively. */
function inlinePlainText(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map((child) => inlinePlainText(child)).join("");
  }
  if (!content || typeof content !== "object") return "";
  const record = content as NoteBlockRecord;
  return typeof record.text === "string" ? record.text : "";
}

/** The whole text of a block: inline content plus nested children. */
function blockPlainText(block: NoteBlockRecord): string {
  let text = inlinePlainText(block.content);
  for (const child of childBlocks(block)) {
    text += (text ? "\n" : "") + blockPlainText(child);
  }
  return text;
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_]/.test(char);
}

function repeat(char: string, count: number): string {
  return new Array(count + 1).join(char);
}

/** Trim trailing spaces/tabs from a line (soft break normalization). */
function trimRight(line: string): string {
  return line.replace(/[ \t]+$/, "");
}

// ---------------------------------------------------------------------------
// Serialization: blocks -> markdown
// ---------------------------------------------------------------------------

/**
 * Escape literal text so the parser reads it back verbatim. Backslashes,
 * emphasis characters and backticks are escaped always; `[` is escaped when
 * it would otherwise form a link (`[...](...)`).
 */
function escapeInlineText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/([`*_~])/g, "\\$1")
    .replace(/\[([^\]]*)\]\(/g, "\\[$1](");
}

/** Wrap literal text in a code span, choosing a fence longer than any run. */
function codeSpan(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = repeat("`", longest + 1);
  return `${fence}${text}${fence}`;
}

/**
 * Wrap styled text, keeping surrounding whitespace outside the wrapper so
 * the emphasis always opens and closes on a non-space character.
 */
function wrapStyled(text: string, open: string, close: string): string {
  const lead = text.match(/^\s+/)?.[0] ?? "";
  const trail = text.match(/\s+$/)?.[0] ?? "";
  const core = text.slice(lead.length, text.length - trail.length);
  if (!core) return text;
  return `${lead}${open}${core}${close}${trail}`;
}

/** Escape a link destination for embedding in `(...)`. */
function escapeLinkDestination(href: string): string {
  let escaped = href.replace(/\\/g, "\\\\").replace(/([()])/g, "\\$1");
  if (/[\s]/.test(escaped)) escaped = `<${escaped}>`;
  return escaped;
}

/** Serialize inline content (text and links) to markdown. */
function inlineToMarkdown(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const node of content) {
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    const record = node as NoteBlockRecord;
    if (record.type === "text") {
      let text = typeof record.text === "string" ? record.text : "";
      const styles =
        record.styles &&
        typeof record.styles === "object" &&
        !Array.isArray(record.styles)
          ? (record.styles as Record<string, unknown>)
          : {};
      text = styles.code ? codeSpan(text) : escapeInlineText(text);
      if (styles.strike) text = wrapStyled(text, "~~", "~~");
      if (styles.italic) text = wrapStyled(text, "*", "*");
      if (styles.bold) text = wrapStyled(text, "**", "**");
      out += text;
    } else if (record.type === "link") {
      const href = typeof record.href === "string" ? record.href : "";
      out += `[${inlineToMarkdown(record.content)}](${escapeLinkDestination(href)})`;
    }
  }
  return out;
}

/**
 * Escape a line whose leading characters would otherwise start a block
 * construct (heading, quote, list item, fence, divider, table).
 */
function escapeLineStart(line: string): string {
  if (!line) return line;
  if (
    /^(#{1,6})([ \t]|$)/.test(line) ||
    /^>/.test(line) ||
    /^([-+*])([ \t]|$)/.test(line) ||
    /^\d{1,9}[.)]([ \t]|$)/.test(line) ||
    /^(`{3,}|~{3,})/.test(line) ||
    /^([-*_])([ \t]*\1){2,}[ \t]*$/.test(line) ||
    /^\|/.test(line)
  ) {
    return `\\${line}`;
  }
  return line;
}

/** `#` runs at the end of a heading would be stripped as closing hashes. */
function escapeHeadingText(text: string): string {
  const trailing = /(^|\s)#+\s*$/.exec(text);
  if (!trailing) return text;
  const index = text.lastIndexOf("#");
  return `${text.slice(0, index)}\\${text.slice(index)}`;
}

function indentOf(depth: number): string {
  return repeat(" ", depth * 2);
}

/** The `props.level` of a heading, clamped to 1-6. */
function headingLevel(block: NoteBlockRecord): number {
  const level = blockProps(block)?.level;
  const value = typeof level === "number" ? level : 1;
  return Math.min(Math.max(Math.trunc(value), 1), 6);
}

function serializeParagraphLike(
  block: NoteBlockRecord,
  depth: number,
): string[] {
  const text = inlineToMarkdown(block.content);
  const lines = text.split("\n");
  if (block.type === "heading") {
    const hashes = repeat("#", headingLevel(block));
    const first = lines.shift() ?? "";
    const rendered = first
      ? `${hashes} ${escapeLineStart(escapeHeadingText(first))}`
      : hashes;
    const rest = lines.map((line) => indentOf(depth) + escapeLineStart(line));
    return [indentOf(depth) + rendered, ...rest];
  }
  return lines.map((line) => indentOf(depth) + escapeLineStart(line));
}

function serializeCodeBlock(
  block: NoteBlockRecord,
  depth: number,
): string[] {
  const language = blockProps(block)?.language;
  const info =
    typeof language === "string" && language !== "" && language !== "text"
      ? language
      : "";
  const code = inlinePlainText(block.content);
  const runs = code.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = repeat("`", Math.max(3, longest + 1));
  return [
    indentOf(depth) + fence + info,
    ...code.split("\n").map((line) => indentOf(depth) + line),
    indentOf(depth) + fence,
  ];
}

function tableCellText(cell: unknown): string {
  if (!cell || typeof cell !== "object" || Array.isArray(cell)) return "";
  return inlineToMarkdown((cell as NoteBlockRecord).content)
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ")
    .replace(/[ \t]+$/, "");
}

function cellAlignment(cell: unknown): "left" | "center" | "right" {
  if (!cell || typeof cell !== "object" || Array.isArray(cell)) return "left";
  const props = blockProps(cell as NoteBlockRecord);
  const alignment = props?.textAlignment;
  return alignment === "center" || alignment === "right" ? alignment : "left";
}

function serializeTable(block: NoteBlockRecord, depth: number): string[] {
  const content = block.content;
  const rows =
    content && typeof content === "object" && !Array.isArray(content)
      ? (content as NoteBlockRecord).rows
      : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return [indentOf(depth) + "|  |"];

  const asRow = (row: unknown): { cells: unknown[] } | null =>
    row && typeof row === "object" && !Array.isArray(row) &&
    Array.isArray((row as NoteBlockRecord).cells)
      ? { cells: (row as NoteBlockRecord).cells as unknown[] }
      : null;

  const parsedRows = rows.map(asRow).filter((row): row is { cells: unknown[] } => row !== null);
  if (parsedRows.length === 0) return [indentOf(depth) + "|  |"];

  const header = parsedRows[0] ?? { cells: [] };
  const columnCount = Math.max(...parsedRows.map((row) => row.cells.length), 1);
  const alignments = Array.from({ length: columnCount }, (_, index) =>
    cellAlignment(header.cells[index]),
  );

  const renderRow = (row: { cells: unknown[] }) =>
    `${indentOf(depth)}| ${Array.from({ length: columnCount }, (_, index) =>
      tableCellText(row.cells[index]),
    ).join(" | ")} |`;

  const delimiter = `${indentOf(depth)}| ${alignments
    .map((alignment) =>
      alignment === "center"
        ? ":---:"
        : alignment === "right"
          ? "---:"
          : "---",
    )
    .join(" | ")} |`;

  return [renderRow(header), delimiter, ...parsedRows.slice(1).map(renderRow)];
}

function serializeImage(block: NoteBlockRecord, depth: number): string[] {
  const props = blockProps(block);
  const url = typeof props?.url === "string" ? props.url : "";
  const caption = typeof props?.caption === "string" ? props.caption : "";
  return [
    `${indentOf(depth)}![${caption.replace(/\n/g, " ")}](${escapeLinkDestination(url)})`,
  ];
}

/** Media blocks cannot become markdown; degrade them to a titled link. */
function serializeMediaLink(block: NoteBlockRecord, depth: number): string[] {
  const props = blockProps(block);
  const url = typeof props?.url === "string" ? props.url : "";
  const name =
    typeof props?.name === "string" && props.name !== ""
      ? props.name
      : typeof props?.caption === "string" && props.caption !== ""
        ? props.caption
        : String(block.type ?? "file");
  if (!url) {
    const text = blockPlainText(block);
    return text
      ? text.split("\n").map((line) => indentOf(depth) + escapeLineStart(line))
      : [];
  }
  return [
    `${indentOf(depth)}[${name.replace(/\n/g, " ")}](${escapeLinkDestination(url)})`,
  ];
}

function serializeBlocks(blocks: NoteBlockRecord[], depth: number): string[] {
  const lines: string[] = [];
  let numberedCounter = 0;
  /** The previous block's lines can absorb a following text line. */
  let previousTexty = false;
  let previousListItem = false;

  const ensureBlankBeforeTexty = () => {
    if (depth !== 0) return;
    if (!previousTexty && !previousListItem) return;
    if (lines.length === 0 || lines[lines.length - 1] === "") return;
    lines.push("");
  };

  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const type = typeof block.type === "string" ? block.type : "unknown";

    switch (type) {
      case "paragraph":
      case "heading":
        if (type === "paragraph") ensureBlankBeforeTexty();
        lines.push(...serializeParagraphLike(block, depth));
        previousTexty = true;
        previousListItem = false;
        numberedCounter = 0;
        break;
      case "bulletListItem":
      case "toggleListItem": {
        const text = inlineToMarkdown(block.content);
        lines.push(
          text
            ? `${indentOf(depth)}- ${escapeLineStart(text)}`
            : `${indentOf(depth)}-`,
        );
        lines.push(...serializeBlocks(childBlocks(block), depth + 1));
        previousTexty = false;
        previousListItem = true;
        numberedCounter = 0;
        break;
      }
      case "numberedListItem": {
        numberedCounter += 1;
        const text = inlineToMarkdown(block.content);
        lines.push(
          text
            ? `${indentOf(depth)}${numberedCounter}. ${escapeLineStart(text)}`
            : `${indentOf(depth)}${numberedCounter}.`,
        );
        lines.push(...serializeBlocks(childBlocks(block), depth + 1));
        previousTexty = false;
        previousListItem = true;
        break;
      }
      case "checkListItem": {
        const checked = blockProps(block)?.checked === true;
        const text = inlineToMarkdown(block.content);
        lines.push(
          `${indentOf(depth)}- [${checked ? "x" : " "}] ${escapeLineStart(text)}`,
        );
        lines.push(...serializeBlocks(childBlocks(block), depth + 1));
        previousTexty = false;
        previousListItem = true;
        numberedCounter = 0;
        break;
      }
      case "quote": {
        const text = inlineToMarkdown(block.content);
        lines.push(
          ...text
            .split("\n")
            .map((line) => `${indentOf(depth)}> ${escapeLineStart(line)}`),
        );
        lines.push(...serializeBlocks(childBlocks(block), depth));
        previousTexty = false;
        previousListItem = false;
        break;
      }
      case "codeBlock":
        lines.push(...serializeCodeBlock(block, depth));
        previousTexty = false;
        previousListItem = false;
        numberedCounter = 0;
        break;
      case "table":
        lines.push(...serializeTable(block, depth));
        previousTexty = false;
        previousListItem = false;
        numberedCounter = 0;
        break;
      case "divider":
        lines.push(`${indentOf(depth)}---`);
        previousTexty = false;
        previousListItem = false;
        numberedCounter = 0;
        break;
      case "image":
        lines.push(...serializeImage(block, depth));
        previousTexty = false;
        previousListItem = false;
        numberedCounter = 0;
        break;
      case "video":
      case "audio":
      case "file":
        ensureBlankBeforeTexty();
        lines.push(...serializeMediaLink(block, depth));
        previousTexty = true;
        previousListItem = false;
        numberedCounter = 0;
        break;
      default: {
        // Unknown or layout blocks (columnList, column): keep their text and
        // flatten their children so nothing is silently dropped.
        ensureBlankBeforeTexty();
        const text = blockPlainText(block);
        lines.push(
          ...text
            .split("\n")
            .map((line) => indentOf(depth) + escapeLineStart(line)),
        );
        previousTexty = true;
        previousListItem = false;
        numberedCounter = 0;
        break;
      }
    }
  }
  return lines;
}

/**
 * Serialize blocks to a markdown source. Every paragraph-like line escapes
 * leading characters that the parser would read as block syntax, so the
 * round trip is faithful for everything markdown can represent.
 */
export function noteBlocksToMarkdown(blocks: NoteBlockRecord[]): string {
  const lines = serializeBlocks(blocks, 0);
  const text = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "");
  return text === "" ? "" : `${text}\n`;
}

// ---------------------------------------------------------------------------
// Loss detection
// ---------------------------------------------------------------------------

const INLINE_TEXT_LOSSES: Array<[string, (styles: Record<string, unknown>) => boolean]> = [
  ["Underline", (styles) => styles.underline === true],
  [
    "Highlight colors",
    (styles) =>
      typeof styles.backgroundColor === "string" &&
      styles.backgroundColor !== "default",
  ],
  [
    "Text colors",
    (styles) =>
      typeof styles.textColor === "string" && styles.textColor !== "default",
  ],
];

function walkInlineLosses(
  content: unknown,
  add: (label: string) => void,
): void {
  if (Array.isArray(content)) {
    for (const child of content) walkInlineLosses(child, add);
    return;
  }
  if (!content || typeof content !== "object") return;
  const record = content as NoteBlockRecord;
  if (record.type === "text") {
    const styles =
      record.styles &&
      typeof record.styles === "object" &&
      !Array.isArray(record.styles)
        ? (record.styles as Record<string, unknown>)
        : {};
    for (const [label, matches] of INLINE_TEXT_LOSSES) {
      if (matches(styles)) add(label);
    }
  } else if (record.type === "link") {
    walkInlineLosses(record.content, add);
  }
}

function walkBlockLosses(
  block: NoteBlockRecord,
  add: (label: string) => void,
): void {
  const type = typeof block.type === "string" ? block.type : "";
  const props = blockProps(block);

  if (type === "columnList" || type === "column") add("Column layouts");
  if (type === "video" || type === "audio" || type === "file") {
    add("Videos, audio and files");
  }
  if (type === "toggleListItem") add("Collapsible sections");
  if (type !== "" && !BLOCK_TYPES.has(type)) add("Unsupported blocks");
  if (
    (type === "paragraph" || type === "heading") &&
    typeof props?.textAlignment === "string" &&
    props.textAlignment !== "left"
  ) {
    add("Text alignment");
  }

  walkInlineLosses(block.content, add);

  // Table cells hold their own inline content inside `tableContent`.
  if (type === "table") {
    const content = block.content;
    if (content && typeof content === "object" && !Array.isArray(content)) {
      const rows = (content as NoteBlockRecord).rows;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!row || typeof row !== "object" || Array.isArray(row)) continue;
          const cells = (row as NoteBlockRecord).cells;
          if (Array.isArray(cells)) {
            for (const cell of cells) {
              if (!cell || typeof cell !== "object" || Array.isArray(cell)) {
                continue;
              }
              const cellRecord = cell as NoteBlockRecord;
              const cellProps = blockProps(cellRecord);
              if (
                typeof cellProps?.backgroundColor === "string" &&
                cellProps.backgroundColor !== "default"
              ) {
                add("Highlight colors");
              }
              if (
                typeof cellProps?.textColor === "string" &&
                cellProps.textColor !== "default"
              ) {
                add("Text colors");
              }
              walkInlineLosses(cellRecord.content, add);
            }
          }
        }
      }
    }
  }

  // Layout blocks nest other blocks inside `content`; ordinary blocks keep
  // inline content there. Only block-shaped children are walked as blocks.
  if (type === "columnList" || type === "column" || !BLOCK_TYPES.has(type)) {
    const content = block.content;
    if (Array.isArray(content)) {
      for (const child of content) {
        if (
          child &&
          typeof child === "object" &&
          !Array.isArray(child) &&
          typeof (child as NoteBlockRecord).type === "string" &&
          BLOCK_TYPES.has((child as NoteBlockRecord).type as string)
        ) {
          walkBlockLosses(child as NoteBlockRecord, add);
        }
      }
    }
  }
  for (const child of childBlocks(block)) walkBlockLosses(child, add);
}

/**
 * Human-readable labels for content the markdown round trip cannot keep,
 * in a stable order. Empty when switching is lossless.
 */
export function noteMarkdownLossLabels(blocks: NoteBlockRecord[]): string[] {
  const labels = new Set<string>();
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    walkBlockLosses(block, (label) => labels.add(label));
  }
  return [
    "Text colors",
    "Highlight colors",
    "Underline",
    "Text alignment",
    "Column layouts",
    "Videos, audio and files",
    "Collapsible sections",
    "Unsupported blocks",
  ].filter((label) => labels.has(label));
}

// ---------------------------------------------------------------------------
// Parsing: markdown -> blocks
// ---------------------------------------------------------------------------

type InlineStyles = Record<string, boolean | string>;

interface InlineTextNode {
  type: "text";
  text: string;
  styles: InlineStyles;
}

interface InlineLinkNode {
  type: "link";
  href: string;
  content: InlineNode[];
}

type InlineNode = InlineTextNode | InlineLinkNode;

const BLOCK_IMAGE_PATTERN = /^[ ]{0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)[ \t]*$/;
const FENCE_PATTERN = /^(\s*)(`{3,}|~{3,})(.*)$/;
const HEADING_PATTERN = /^[ ]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const THEMATIC_BREAK_PATTERN = /^[ ]{0,3}(([*][ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const QUOTE_PATTERN = /^[ ]{0,3}>[ \t]?(.*)$/;
const LIST_PATTERN = /^([ ]*)([-+*]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const TASK_PATTERN = /^\[([ xX])\](?:[ \t]+(.*))?$/;
const TABLE_DELIMITER_PATTERN = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function leadingIndent(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Image sources the app can render safely. External `javascript:` and other
 * scheme URLs are refused so an imported document can never smuggle one.
 */
export function safeNoteImageSource(url: string): string | null {
  if (/^https?:\/\//i.test(url)) return url;
  if (/^data:image\//i.test(url)) return url;
  if (/^\/api\/images\/[^/\s]+/.test(url)) return url;
  return null;
}

function defaultCreateId(): string {
  const cryptoApi = (globalThis.crypto as Crypto | undefined)?.randomUUID;
  const uuid = typeof cryptoApi === "function" ? cryptoApi.call(globalThis.crypto) : null;
  return `block-${uuid ?? Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

interface MarkdownParseOptions {
  /** Block id factory, injectable for deterministic tests. */
  createId?: () => string;
}

interface ListMarker {
  indent: number;
  kind: "bullet" | "ordered";
  bulletChar: string;
  delimiter: string;
  contentStart: number;
  content: string;
}

function matchListMarker(line: string): ListMarker | null {
  const match = LIST_PATTERN.exec(line);
  if (!match) return null;
  const indent = match[1]?.length ?? 0;
  const marker = match[2] ?? "";
  const kind = marker === "-" || marker === "+" || marker === "*"
    ? "bullet"
    : "ordered";
  const bulletChar = kind === "bullet" ? marker : "-";
  const delimiter = kind === "ordered" ? (marker.includes(")") ? ")" : ".") : "";
  return {
    indent,
    kind,
    bulletChar,
    delimiter,
    contentStart: indent + marker.length + (match[3] ?? "").length,
    content: match[4] ?? "",
  };
}

function sameListFamily(a: ListMarker, b: ListMarker): boolean {
  return a.kind === b.kind && (a.kind === "bullet" || a.delimiter === b.delimiter);
}

function listItemType(
  marker: ListMarker,
  content: string,
): { type: "bulletListItem" | "numberedListItem" | "checkListItem"; props: Record<string, unknown>; text: string } {
  if (marker.kind === "ordered") {
    return { type: "numberedListItem", props: {}, text: content };
  }
  const task = TASK_PATTERN.exec(content);
  if (task) {
    return {
      type: "checkListItem",
      props: { checked: task[1]?.toLowerCase() === "x" },
      text: task[2] ?? "",
    };
  }
  return { type: "bulletListItem", props: {}, text: content };
}

// -- Inline parsing --------------------------------------------------------

function countRun(source: string, index: number, char: string): number {
  let end = index;
  while (end < source.length && source[end] === char) end++;
  return end - index;
}

function validEmphasisContent(content: string): boolean {
  return (
    content.length > 0 &&
    !/^\s/.test(content) &&
    !/\s$/.test(content)
  );
}

function applyMark(nodes: InlineNode[], mark: "bold" | "italic" | "strike"): InlineNode[] {
  return nodes.map((node) => {
    if (node.type === "text") {
      return { ...node, styles: { ...node.styles, [mark]: true } };
    }
    return { ...node, content: applyMark(node.content, mark) };
  });
}

function unescapeLinkDestination(raw: string): string {
  let destination = raw.trim();
  const wrapped = destination.startsWith("<") && destination.endsWith(">");
  if (wrapped) destination = destination.slice(1, -1);
  else {
    const cut = destination.search(/\s/);
    if (cut !== -1) destination = destination.slice(0, cut);
  }
  return destination.replace(/\\([\\()])/g, "$1");
}

/**
 * Scan for the closing run of `char` that can end emphasis opened at `open`,
 * returning the index of the closing run start or -1.
 */
function findEmphasisClose(
  source: string,
  open: number,
  openRun: number,
  char: string,
  minimumRun: number,
  wordBoundary: boolean,
): number {
  for (let index = open + openRun; index < source.length; index++) {
    if (source[index] === "\\") {
      index += 1;
      continue;
    }
    if (source[index] !== char) continue;
    const run = countRun(source, index, char);
    if (run < minimumRun) continue;
    if (wordBoundary && isWordChar(source[index - 1])) continue;
    const content = source.slice(open + openRun, index);
    if (!validEmphasisContent(content)) continue;
    return index;
  }
  return -1;
}

/**
 * Parse inline markdown into BlockNote inline content (text and link nodes).
 * Never throws on well-formed strings; unmatched delimiters stay literal.
 */
function parseInline(source: string): InlineNode[] {
  const nodes: InlineNode[] = [];

  const pushText = (text: string, styles: InlineStyles = {}) => {
    if (!text) return;
    const last = nodes[nodes.length - 1];
    if (last && last.type === "text") {
      const same = Object.keys(styles).every(
        (key) => last.styles[key] === styles[key],
      ) && Object.keys(last.styles).every(
        (key) => styles[key] === last.styles[key],
      );
      if (same) {
        last.text += text;
        return;
      }
    }
    nodes.push({ type: "text", text, styles });
  };

  let index = 0;
  while (index < source.length) {
    const char = source[index];

    if (char === "\\") {
      pushText(source[index + 1] ?? "");
      index += 2;
      continue;
    }

    if (char === "`") {
      const run = countRun(source, index, "`");
      let close = -1;
      for (let cursor = index + run; cursor < source.length; cursor++) {
        if (source[cursor] === "`") {
          const closeRun = countRun(source, cursor, "`");
          if (closeRun === run) {
            close = cursor;
            break;
          }
          cursor += closeRun - 1;
        }
      }
      if (close !== -1) {
        let content = source.slice(index + run, close);
        if (
          content.length >= 2 &&
          content.startsWith(" ") &&
          content.endsWith(" ") &&
          content.trim() !== ""
        ) {
          content = content.slice(1, -1);
        }
        pushText(content, { code: true });
        index = close + run;
        continue;
      }
      pushText("`");
      index += 1;
      continue;
    }

    if (char === "[") {
      let depth = 0;
      let close = -1;
      for (let cursor = index + 1; cursor < source.length; cursor++) {
        const candidate = source[cursor];
        if (candidate === "\\") {
          cursor += 1;
          continue;
        }
        if (candidate === "[") depth += 1;
        if (candidate === "]") {
          if (depth === 0) {
            close = cursor;
            break;
          }
          depth -= 1;
        }
      }
      if (close !== -1 && source[close + 1] === "(") {
        let parenDepth = 0;
        let end = -1;
        for (let cursor = close + 2; cursor < source.length; cursor++) {
          const candidate = source[cursor];
          if (candidate === "\\") {
            cursor += 1;
            continue;
          }
          if (candidate === "(") parenDepth += 1;
          if (candidate === ")") {
            if (parenDepth === 0) {
              end = cursor;
              break;
            }
            parenDepth -= 1;
          }
        }
        if (end !== -1) {
          const href = unescapeLinkDestination(source.slice(close + 2, end));
          if (href !== "") {
            const inner = source.slice(index + 1, close);
            nodes.push({
              type: "link",
              href,
              content: parseInline(inner),
            });
            index = end + 1;
            continue;
          }
        }
      }
      pushText("[");
      index += 1;
      continue;
    }

    if (char === "*" || char === "_" || char === "~") {
      const run = countRun(source, index, char);
      const wordBoundary = char === "_";
      const canOpen =
        !wordBoundary || !isWordChar(source[index - 1]);
      let matched = false;

      const attempt = (
        minimumRun: number,
        marks: Array<"bold" | "italic" | "strike">,
      ): boolean => {
        if (run < minimumRun) return false;
        const close = findEmphasisClose(
          source,
          index,
          run,
          char,
          minimumRun,
          wordBoundary,
        );
        if (close === -1) return false;
        const inner = source.slice(index + run, close);
        let contentNodes = parseInline(inner);
        for (const mark of marks) contentNodes = applyMark(contentNodes, mark);
        nodes.push(...contentNodes);
        index = close + countRun(source, close, char);
        return true;
      };

      if (canOpen && char === "~") {
        matched = attempt(2, ["strike"]);
      } else if (canOpen && char === "*") {
        if (run >= 3) matched = attempt(3, ["bold", "italic"]);
        else if (run === 2) matched = attempt(2, ["bold"]);
        else matched = attempt(1, ["italic"]);
      } else if (canOpen && char === "_") {
        if (run >= 3) matched = attempt(3, ["bold", "italic"]);
        else if (run === 2) matched = attempt(2, ["bold"]);
        else matched = attempt(1, ["italic"]);
      }

      if (matched) continue;
      pushText(source.slice(index, index + run));
      index += run;
      continue;
    }

    let cursor = index;
    while (
      cursor < source.length &&
      !"\\`*_~[".includes(source[cursor] ?? "")
    ) {
      cursor += 1;
    }
    pushText(source.slice(index, cursor));
    index = cursor;
  }

  return nodes;
}

// -- Block parsing ---------------------------------------------------------

interface ParseCursor {
  lines: string[];
  index: number;
  createId: () => string;
}

function block(
  cursor: ParseCursor,
  type: string,
  props: Record<string, unknown>,
  content: unknown,
): NoteBlockRecord {
  return { id: cursor.createId(), type, props, content, children: [] };
}

function textNode(text: string, styles: InlineStyles = {}): NoteBlockRecord {
  return { type: "text", text, styles };
}

function inlineContent(nodes: InlineNode[]): NoteBlockRecord[] {
  return nodes.map((node) =>
    node.type === "text"
      ? { type: "text", text: node.text, styles: node.styles }
      : { type: "link", href: node.href, content: inlineContent(node.content) },
  );
}

interface FenceMatch {
  indent: number;
  char: string;
  length: number;
  info: string;
}

function matchFence(line: string): FenceMatch | null {
  const match = FENCE_PATTERN.exec(line);
  if (!match) return null;
  const fence = match[2] ?? "";
  return {
    indent: match[1]?.length ?? 0,
    char: fence[0] ?? "`",
    length: fence.length,
    info: match[3] ?? "",
  };
}

function parseFence(cursor: ParseCursor, fence: FenceMatch): NoteBlockRecord {
  const content: string[] = [];
  let index = cursor.index + 1;
  for (; index < cursor.lines.length; index++) {
    const line = cursor.lines[index] ?? "";
    const close = /^\s*([`~]+)\s*$/.exec(line);
    const closeFence = close?.[1] ?? "";
    if (
      close &&
      closeFence.startsWith(fence.char) &&
      closeFence.length >= fence.length
    ) {
      index += 1;
      break;
    }
    content.push(line.replace(new RegExp(`^ {0,${fence.indent}}`), ""));
  }
  cursor.index = index;

  const info = fence.info.trim();
  const language = info === "" ? "text" : (info.split(/\s+/)[0] ?? "").replace(/^\{|\}$/g, "");
  return block(
    cursor,
    "codeBlock",
    { language: language === "" ? "text" : language },
    [textNode(content.join("\n"))],
  );
}

function parseHeading(cursor: ParseCursor, line: string): NoteBlockRecord {
  const match = HEADING_PATTERN.exec(line);
  const hashes = match?.[1] ?? "#";
  let content = match?.[2] ?? "";
  content = content.replace(/[ \t]+#+[ \t]*$/, "");
  cursor.index += 1;
  return block(cursor, "heading", { level: hashes.length }, inlineContent(parseInline(content)));
}

function parseQuote(cursor: ParseCursor, createId: () => string): NoteBlockRecord[] {
  const innerLines: string[] = [];
  while (cursor.index < cursor.lines.length) {
    const line = cursor.lines[cursor.index] ?? "";
    const match = QUOTE_PATTERN.exec(line);
    if (!match) break;
    innerLines.push(match[1] ?? "");
    cursor.index += 1;
  }
  const inner = parseLines(innerLines, createId);
  return flattenQuote(inner, createId);
}

/** Text lines of a block, for the quote flattening below. */
function blockTextLines(block: NoteBlockRecord): string[] {
  const type = typeof block.type === "string" ? block.type : "";
  switch (type) {
    case "paragraph":
    case "heading":
      return inlinePlainText(block.content).split("\n");
    case "bulletListItem":
    case "toggleListItem":
      return [`- ${inlinePlainText(block.content)}`];
    case "numberedListItem":
      return [`1. ${inlinePlainText(block.content)}`];
    case "checkListItem": {
      const checked = blockProps(block)?.checked === true;
      return [`- [${checked ? "x" : " "}] ${inlinePlainText(block.content)}`];
    }
    case "codeBlock":
      return inlinePlainText(block.content).split("\n");
    case "table": {
      const content = block.content;
      if (content && typeof content === "object" && !Array.isArray(content)) {
        const rows = (content as NoteBlockRecord).rows;
        if (Array.isArray(rows)) {
          return rows
            .map((row) => {
              if (!row || typeof row !== "object" || Array.isArray(row)) return "";
              const cells = (row as NoteBlockRecord).cells;
              return Array.isArray(cells)
                ? cells.map((cell) => tableCellText(cell)).join(" | ")
                : "";
            })
            .filter((line) => line !== "");
        }
      }
      return [];
    }
    case "divider":
      return [];
    case "image": {
      const caption = blockProps(block)?.caption;
      return typeof caption === "string" && caption !== "" ? [caption] : [];
    }
    case "quote":
      return inlinePlainText(block.content).split("\n");
    default:
      return blockPlainText(block).split("\n").filter((line) => line !== "");
  }
}

/**
 * BlockNote quotes hold a single inline text per block, so nested structure
 * inside a quote (paragraphs, lists) is flattened into one quote block per
 * line — every line keeps its `>` styling without losing text.
 */
function flattenQuote(
  inner: NoteBlockRecord[],
  createId: () => string,
): NoteBlockRecord[] {
  const blocks: NoteBlockRecord[] = [];
  for (const innerBlock of inner) {
    for (const line of blockTextLines(innerBlock)) {
      blocks.push({
        id: createId(),
        type: "quote",
        props: {},
        content: inlineContent(parseInline(line)),
        children: [],
      });
    }
  }
  return blocks;
}

interface ParsedListItem {
  marker: ListMarker;
  type: "bulletListItem" | "numberedListItem" | "checkListItem";
  props: Record<string, unknown>;
  contentLines: string[];
  children: NoteBlockRecord[] | null;
}

function parseList(cursor: ParseCursor): NoteBlockRecord[] {
  const firstLine = cursor.lines[cursor.index] ?? "";
  const first = matchListMarker(firstLine);
  if (!first) {
    cursor.index += 1;
    return [];
  }

  const items: ParsedListItem[] = [];

  while (cursor.index < cursor.lines.length) {
    const line = cursor.lines[cursor.index] ?? "";

    if (isBlank(line)) {
      // A blank line ends the item; a sibling at the same indent resumes the
      // list (CommonMark loose lists).
      let look = cursor.index + 1;
      while (look < cursor.lines.length && isBlank(cursor.lines[look] ?? "")) {
        look += 1;
      }
      if (look < cursor.lines.length) {
        const marker = matchListMarker(cursor.lines[look] ?? "");
        if (marker && marker.indent === first.indent && sameListFamily(marker, first)) {
          cursor.index = look;
          continue;
        }
      }
      break;
    }

    const marker = matchListMarker(line);
    if (marker && marker.indent === first.indent && sameListFamily(marker, first)) {
      const shaped = listItemType(marker, marker.content);
      const item: ParsedListItem = {
        marker,
        type: shaped.type,
        props: shaped.props,
        contentLines: [shaped.text],
        children: null,
      };
      items.push(item);
      cursor.index += 1;

      // Continuation: indented lines belong to the item; deeper list markers
      // start a nested list; unindented non-block lines continue lazily.
      for (;;) {
        if (cursor.index >= cursor.lines.length) break;
        const continuation = cursor.lines[cursor.index] ?? "";
        if (isBlank(continuation)) break;
        const continuationIndent = leadingIndent(continuation);
        if (continuationIndent > first.indent) {
          const nested = matchListMarker(continuation);
          if (nested && nested.indent > first.indent) {
            const children = parseList(cursor);
            if (children.length > 0) item.children = children;
            continue;
          }
          item.contentLines.push(trimRight(continuation.trim()));
          cursor.index += 1;
          continue;
        }
        const sibling = matchListMarker(continuation);
        if (sibling && sibling.indent === first.indent && sameListFamily(sibling, first)) {
          break;
        }
        if (!startsBlock(continuation)) {
          item.contentLines.push(trimRight(continuation.trim()));
          cursor.index += 1;
          continue;
        }
        break;
      }
      continue;
    }

    // Lazy continuation of the previous item's paragraph.
    if (items.length > 0 && leadingIndent(line) <= first.indent && !startsBlock(line)) {
      items[items.length - 1]?.contentLines.push(trimRight(line.trim()));
      cursor.index += 1;
      continue;
    }
    break;
  }

  return buildListBlocks(cursor, items);
}

function buildListBlocks(
  cursor: ParseCursor,
  items: ParsedListItem[],
): NoteBlockRecord[] {
  return items.map((item) => ({
    id: cursor.createId(),
    type: item.type,
    props: item.props,
    content: inlineContent(parseInline(item.contentLines.join(" ").trim())),
    children: item.children ?? [],
  }));
}

function startsBlock(line: string): boolean {
  if (isBlank(line)) return true;
  if (matchFence(line)) return true;
  if (HEADING_PATTERN.test(line)) return true;
  if (THEMATIC_BREAK_PATTERN.test(line)) return true;
  if (QUOTE_PATTERN.test(line)) return true;
  const marker = matchListMarker(line);
  if (marker && marker.indent <= 3) return true;
  if (BLOCK_IMAGE_PATTERN.test(line)) return true;
  return false;
}

function parseParagraph(cursor: ParseCursor): NoteBlockRecord | null {
  const parts = [trimRight(cursor.lines[cursor.index] ?? "")];
  cursor.index += 1;
  while (cursor.index < cursor.lines.length) {
    const line = cursor.lines[cursor.index] ?? "";
    if (isBlank(line) || startsBlock(line)) break;
    // A table row followed by a delimiter row starts a table, which ends the
    // paragraph (GFM behaviour).
    if (
      isTableRow(line) &&
      cursor.index + 1 < cursor.lines.length &&
      TABLE_DELIMITER_PATTERN.test(cursor.lines[cursor.index + 1] ?? "")
    ) {
      break;
    }
    parts.push(trimRight(line.trim()));
    cursor.index += 1;
  }
  const text = parts.filter((part) => part !== "").join(" ");
  if (text === "") return null;
  return block(cursor, "paragraph", {}, inlineContent(parseInline(text)));
}

// -- Tables ----------------------------------------------------------------

function splitTableRow(line: string): string[] {
  let stripped = line.trim();
  if (stripped.startsWith("|")) stripped = stripped.slice(1);
  if (stripped.endsWith("|") && !stripped.endsWith("\\|")) {
    stripped = stripped.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < stripped.length; index++) {
    const char = stripped[index];
    if (char === "\\" && index + 1 < stripped.length) {
      current += stripped[index + 1];
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function tableAlignment(delimiter: string): "left" | "center" | "right" {
  const starts = delimiter.startsWith(":");
  const ends = delimiter.endsWith(":");
  if (starts && ends) return "center";
  if (starts) return "left";
  if (ends) return "right";
  return "left";
}

function isTableRow(line: string): boolean {
  let escaped = false;
  for (const char of line) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "|") return true;
  }
  return false;
}

function parseTable(cursor: ParseCursor): NoteBlockRecord | null {
  const header = splitTableRow(cursor.lines[cursor.index] ?? "");
  cursor.index += 1;
  const delimiterLine = cursor.lines[cursor.index] ?? "";
  const delimiters = splitTableRow(delimiterLine);
  if (delimiters.length === 0 || !TABLE_DELIMITER_PATTERN.test(delimiterLine.trim())) {
    return null;
  }
  cursor.index += 1;

  const columnCount = Math.max(header.length, delimiters.length, 1);
  const alignments = Array.from({ length: columnCount }, (_, index) =>
    tableAlignment(delimiters[index] ?? "---"),
  );

  const bodyRows: string[][] = [];
  while (cursor.index < cursor.lines.length) {
    const line = cursor.lines[cursor.index] ?? "";
    if (isBlank(line) || !isTableRow(line)) break;
    bodyRows.push(splitTableRow(line));
    cursor.index += 1;
  }

  const cellBlock = (
    cellText: string,
    alignment: "left" | "center" | "right",
  ): NoteBlockRecord => ({
    type: "tableCell",
    props: {
      backgroundColor: "default",
      textColor: "default",
      textAlignment: alignment,
      colspan: 1,
      rowspan: 1,
    },
    content: inlineContent(parseInline(cellText)),
  });

  const renderRow = (row: string[]) => ({
    cells: Array.from({ length: columnCount }, (_, index) =>
      cellBlock(row[index] ?? "", alignments[index] ?? "left"),
    ),
  });

  const rows = [renderRow(header), ...bodyRows.map(renderRow)];

  return {
    id: cursor.createId(),
    type: "table",
    props: {},
    content: {
      type: "tableContent",
      columnWidths: Array.from({ length: columnCount }, () => undefined),
      rows,
    },
    children: [],
  };
}

// -- Entry points ----------------------------------------------------------

function parseLines(
  lines: string[],
  createId: () => string,
): NoteBlockRecord[] {
  const cursor: ParseCursor = { lines, index: 0, createId };
  const blocks: NoteBlockRecord[] = [];

  while (cursor.index < cursor.lines.length) {
    const line = cursor.lines[cursor.index] ?? "";
    if (isBlank(line)) {
      cursor.index += 1;
      continue;
    }

    const fence = matchFence(line);
    if (fence) {
      blocks.push(parseFence(cursor, fence));
      continue;
    }

    if (HEADING_PATTERN.test(line)) {
      blocks.push(parseHeading(cursor, line));
      continue;
    }

    if (THEMATIC_BREAK_PATTERN.test(line)) {
      blocks.push(block(cursor, "divider", {}, []));
      cursor.index += 1;
      continue;
    }

    if (QUOTE_PATTERN.test(line)) {
      blocks.push(...parseQuote(cursor, createId));
      continue;
    }

    const topListMarker = matchListMarker(line);
    if (topListMarker && topListMarker.indent <= 3) {
      blocks.push(...parseList(cursor));
      continue;
    }

    const image = BLOCK_IMAGE_PATTERN.exec(line);
    if (image) {
      const destination = unescapeLinkDestination(image[2] ?? "");
      const safe = safeNoteImageSource(destination);
      if (safe) {
        blocks.push(
          block(cursor, "image", { url: safe, caption: image[1] ?? "" }, []),
        );
        cursor.index += 1;
        continue;
      }
    }

    // Tables: a header row with pipes followed by a delimiter row.
    if (
      isTableRow(line) &&
      cursor.index + 1 < cursor.lines.length &&
      TABLE_DELIMITER_PATTERN.test(cursor.lines[cursor.index + 1] ?? "")
    ) {
      const table = parseTable(cursor);
      if (table) {
        blocks.push(table);
        continue;
      }
    }

    const paragraph = parseParagraph(cursor);
    if (paragraph) blocks.push(paragraph);
  }

  return blocks;
}

/**
 * Parse a raw markdown source into BlockNote-shaped blocks. Unparseable input
 * degrades to literal text instead of throwing or losing content.
 */
export function noteMarkdownToBlocks(
  source: string,
  options: MarkdownParseOptions = {},
): NoteBlockRecord[] {
  const createId = options.createId ?? defaultCreateId;
  const normalized = (source ?? "").replace(/\r\n?/g, "\n");
  if (normalized.trim() === "") return [];
  return parseLines(normalized.split("\n"), createId);
}

/**
 * Like {@link noteMarkdownToBlocks} but returns null instead of throwing, so
 * callers can keep the original source on failure instead of saving empty
 * content.
 */
export function parseNoteMarkdownSafe(
  source: string,
  options: MarkdownParseOptions = {},
): NoteBlockRecord[] | null {
  try {
    return noteMarkdownToBlocks(source, options);
  } catch {
    return null;
  }
}

/**
 * The markdown reference for an image inserted into the source: the file
 * name as alt text, escaped so it can never break out of the `[...]`, and
 * the URL (canonical `/api/images/<id>` or an embedded data URL).
 */
export function noteMarkdownImageLine(name: string, url: string): string {
  const alt = name
    .replace(/\\/g, "")
    .replace(/\r\n?|\n/g, " ")
    .replace(/\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `![${alt}](${url})`;
}
