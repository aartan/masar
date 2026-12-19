import * as React from "react";

import { Check } from "lucide-react";

import type { NoteBlockRecord } from "@/lib/note-document";
import {
  parseNoteMarkdownSafe,
  safeNoteImageSource,
} from "@/lib/note-markdown";

/**
 * Rendered preview of a raw markdown source.
 *
 * The source is parsed into blocks and rendered as React elements — never
 * `innerHTML` — with the same typography the rich editor uses. Links and
 * image sources are sanitized, and a parse/render failure falls back to the
 * raw source as plain text: the user's content is always visible and the
 * preview can never cause (or save) empty content.
 */

function plainText(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map((child) => plainText(child)).join("");
  }
  if (!content || typeof content !== "object") return "";
  const record = content as NoteBlockRecord;
  return typeof record.text === "string" ? record.text : "";
}

/** Links the preview may navigate to; everything else renders as text. */
function safeMarkdownHref(href: string): string | null {
  const trimmed = href.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^mailto:/i.test(trimmed) || /^tel:/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
  return null;
}

function InlineContent({ content }: { content: unknown }) {
  if (!Array.isArray(content)) return null;
  return (
    <>
      {content.map((node, index) => (
        <InlineNode key={index} node={node} />
      ))}
    </>
  );
}

function InlineNode({ node }: { node: unknown }) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  const record = node as NoteBlockRecord;

  if (record.type === "text") {
    let element: React.ReactNode = typeof record.text === "string" ? record.text : "";
    const styles =
      record.styles && typeof record.styles === "object"
        ? (record.styles as Record<string, unknown>)
        : {};
    if (styles.italic) element = <em>{element}</em>;
    if (styles.bold) element = <strong>{element}</strong>;
    if (styles.strike) element = <del>{element}</del>;
    if (styles.code) element = <code>{element}</code>;
    return <>{element}</>;
  }

  if (record.type === "link") {
    const href =
      typeof record.href === "string" ? safeMarkdownHref(record.href) : null;
    if (!href) return <InlineContent content={record.content} />;
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        <InlineContent content={record.content} />
      </a>
    );
  }

  return null;
}

function blockPropsOf(block: NoteBlockRecord): Record<string, unknown> | null {
  return block.props && typeof block.props === "object"
    ? (block.props as Record<string, unknown>)
    : null;
}

function ListChildren({
  children,
  ordered,
}: {
  children: NoteBlockRecord[];
  ordered: boolean;
}) {
  const ListTag = ordered ? "ol" : "ul";
  return (
    <ListTag>
      {children.map((child, index) => (
        <BlockView key={String(child.id ?? index)} block={child} />
      ))}
    </ListTag>
  );
}

function TableView({ block }: { block: NoteBlockRecord }) {
  const content = block.content;
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return null;
  }
  const rows = (content as NoteBlockRecord).rows;
  if (!Array.isArray(rows)) return null;

  const parsedRows = rows
    .map((row) =>
      row && typeof row === "object" && !Array.isArray(row) &&
      Array.isArray((row as NoteBlockRecord).cells)
        ? ((row as NoteBlockRecord).cells as unknown[])
        : null,
    )
    .filter((row): row is unknown[] => row !== null);
  if (parsedRows.length === 0) return null;

  const columnCount = Math.max(...parsedRows.map((row) => row.length), 1);

  return (
    <div className="masar-note-markdown-table">
      <table>
        <tbody>
          {parsedRows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {Array.from({ length: columnCount }, (_, columnIndex) => {
                const CellTag = rowIndex === 0 ? "th" : "td";
                return (
                  <CellTag key={columnIndex}>
                    <InlineContent content={row[columnIndex]} />
                  </CellTag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockView({ block }: { block: NoteBlockRecord }) {
  const type = typeof block.type === "string" ? block.type : "unknown";
  const props = blockPropsOf(block);

  switch (type) {
    case "heading": {
      const level =
        typeof props?.level === "number"
          ? Math.min(Math.max(Math.trunc(props.level), 1), 6)
          : 1;
      const Tag = `h${level}` as "h1";
      return (
        <Tag className={`masar-note-markdown-heading level-${level}`}>
          <InlineContent content={block.content} />
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p>
          <InlineContent content={block.content} />
        </p>
      );
    case "bulletListItem":
    case "numberedListItem":
    case "toggleListItem": {
      const ordered = type === "numberedListItem";
      return (
        <li>
          <InlineContent content={block.content} />
          {Array.isArray(block.children) && block.children.length > 0 && (
            <ListChildren children={block.children} ordered={ordered} />
          )}
        </li>
      );
    }
    case "checkListItem": {
      const checked = props?.checked === true;
      return (
        <li className="masar-note-markdown-task">
          <span
            className="masar-note-markdown-task-box"
            aria-hidden="true"
            data-checked={checked || undefined}
          >
            {checked && <Check className="size-3" strokeWidth={3} />}
          </span>
          <span className="min-w-0">
            <InlineContent content={block.content} />
            {Array.isArray(block.children) && block.children.length > 0 && (
              <ListChildren children={block.children} ordered={false} />
            )}
          </span>
        </li>
      );
    }
    case "quote":
      return (
        <blockquote>
          <InlineContent content={block.content} />
        </blockquote>
      );
    case "codeBlock": {
      const language = typeof props?.language === "string" ? props.language : "";
      return (
        <div className="masar-note-markdown-code">
          {language !== "" && language !== "text" && (
            <span className="masar-note-markdown-code-language">{language}</span>
          )}
          <pre>
            <code>{plainText(block.content)}</code>
          </pre>
        </div>
      );
    }
    case "table":
      return <TableView block={block} />;
    case "image": {
      const source =
        typeof props?.url === "string" ? safeNoteImageSource(props.url) : null;
      const caption = typeof props?.caption === "string" ? props.caption : "";
      if (!source) {
        return caption ? (
          <p className="text-muted-foreground">{caption}</p>
        ) : null;
      }
      return (
        <figure className="masar-note-markdown-image">
          <img src={source} alt={caption} loading="lazy" />
          {caption && <figcaption>{caption}</figcaption>}
        </figure>
      );
    }
    case "divider":
      return <hr className="masar-note-markdown-divider" />;
    case "video":
    case "audio":
    case "file": {
      const name =
        typeof props?.name === "string" && props.name !== ""
          ? props.name
          : typeof props?.caption === "string" && props.caption !== ""
            ? props.caption
            : null;
      const source =
        typeof props?.url === "string" ? safeMarkdownHref(props.url) : null;
      if (!source) {
        return name ? <p className="text-muted-foreground">{name}</p> : null;
      }
      return (
        <p>
          <a href={source} target="_blank" rel="noreferrer noopener">
            {name ?? source}
          </a>
        </p>
      );
    }
    default: {
      const text = plainText(block.content);
      if (text === "") return null;
      return (
        <p>
          <InlineContent content={block.content} />
        </p>
      );
    }
  }
}

/** The raw source shown verbatim when parsing/rendering fails. */
function FallbackSource({ source }: { source: string }) {
  return (
    <div>
      <p className="text-[12.5px] text-muted-foreground">
        Markdown preview unavailable — showing the raw source.
      </p>
      <pre className="masar-note-markdown-fallback">{source}</pre>
    </div>
  );
}

const LIST_TYPES = new Set([
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "toggleListItem",
]);

/** Group consecutive list items into their list container. */
function BlockList({ blocks }: { blocks: NoteBlockRecord[] }) {
  const elements: React.ReactNode[] = [];
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    if (!block) {
      index += 1;
      continue;
    }
    if (!LIST_TYPES.has(block.type as string)) {
      elements.push(
        <BlockView key={String(block.id ?? index)} block={block} />,
      );
      index += 1;
      continue;
    }
    const ordered = block.type === "numberedListItem";
    const group: NoteBlockRecord[] = [];
    while (index < blocks.length && blocks[index]?.type === block.type) {
      const item = blocks[index];
      if (item) group.push(item);
      index += 1;
    }
    const ListTag = ordered ? "ol" : "ul";
    elements.push(
      <ListTag
        key={`${String(group[0]?.id ?? "items")}-${index}-list`}
      >
        {group.map((item, itemIndex) => (
          <BlockView key={String(item.id ?? itemIndex)} block={item} />
        ))}
      </ListTag>,
    );
  }
  return <>{elements}</>;
}

export function NoteMarkdownPreview({ source }: { source: string }) {
  const blocks = React.useMemo(() => parseNoteMarkdownSafe(source), [source]);

  if (blocks === null) return <FallbackSource source={source} />;

  if (blocks.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground" aria-live="polite">
        Nothing to preview yet.
      </p>
    );
  }

  return (
    <div className="masar-note-markdown">
      <BlockList blocks={blocks} />
    </div>
  );
}
