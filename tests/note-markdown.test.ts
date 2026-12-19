import { describe, expect, it } from "vitest";

import type { NoteBlockRecord } from "@/lib/note-document";
import {
  noteBlocksToMarkdown,
  noteMarkdownImageLine,
  noteMarkdownLossLabels,
  noteMarkdownToBlocks,
  parseNoteMarkdownSafe,
  safeNoteImageSource,
} from "@/lib/note-markdown";

let sequence = 0;
function block(
  type: string,
  content: unknown = [],
  props: Record<string, unknown> = {},
  children: NoteBlockRecord[] = [],
): NoteBlockRecord {
  sequence += 1;
  return {
    id: `block-${sequence}`,
    type,
    props,
    content,
    children,
  };
}

function text(
  value: string,
  styles: Record<string, boolean | string> = {},
): NoteBlockRecord {
  return { type: "text", text: value, styles };
}

const paragraph = (nodes: NoteBlockRecord[]) =>
  block("paragraph", nodes, {});
const heading = (level: number, nodes: NoteBlockRecord[]) =>
  block("heading", nodes, { level });
const bullet = (nodes: NoteBlockRecord[], children: NoteBlockRecord[] = []) =>
  block("bulletListItem", nodes, {}, children);
const numbered = (nodes: NoteBlockRecord[], children: NoteBlockRecord[] = []) =>
  block("numberedListItem", nodes, {}, children);
const checklist = (checked: boolean, nodes: NoteBlockRecord[]) =>
  block("checkListItem", nodes, { checked });
const quote = (nodes: NoteBlockRecord[]) => block("quote", nodes, {});
const codeBlock = (language: string, code: string) =>
  block("codeBlock", [text(code)], { language });
const divider = () => block("divider", [], {});
const image = (url: string, caption = "") =>
  block("image", [], { url, caption });

function table(header: string[], alignments: string[], rows: string[][]): NoteBlockRecord {
  const cell = (value: string, alignment: string): NoteBlockRecord => ({
    type: "tableCell",
    props: {
      backgroundColor: "default",
      textColor: "default",
      textAlignment: alignment,
      colspan: 1,
      rowspan: 1,
    },
    content: [text(value)],
  });
  const renderRow = (values: string[]) => ({
    cells: values.map((value, index) => cell(value, alignments[index] ?? "left")),
  });
  return {
    id: `block-${(sequence += 1)}`,
    type: "table",
    props: {},
    content: {
      type: "tableContent",
      columnWidths: header.map(() => undefined),
      rows: [renderRow(header), ...rows.map(renderRow)],
    },
    children: [],
  };
}

/** Strip ids so round-trip comparisons compare content only. */
function stripIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripIds);
  if (!value || typeof value !== "object") return value;
  const record: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === "id") continue;
    record[key] = stripIds(child);
  }
  return record;
}

function roundTrip(blocks: NoteBlockRecord[]): NoteBlockRecord[] {
  const source = noteBlocksToMarkdown(blocks);
  return noteMarkdownToBlocks(source) as NoteBlockRecord[];
}

describe("note markdown serialization", () => {
  it("round-trips headings at every level", () => {
    const blocks = [1, 2, 3, 4, 5, 6].map((level) =>
      heading(level, [text(`Heading ${level}`)]),
    );
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
    expect(noteBlocksToMarkdown(blocks)).toBe(
      "# Heading 1\n## Heading 2\n### Heading 3\n#### Heading 4\n##### Heading 5\n###### Heading 6\n",
    );
  });

  it("round-trips inline styles and combinations", () => {
    const blocks = [
      paragraph([
        text("plain "),
        text("bold", { bold: true }),
        text(" "),
        text("italic", { italic: true }),
        text(" "),
        text("strike", { strike: true }),
        text(" "),
        text("code", { code: true }),
        text(" "),
        text("all", { bold: true, italic: true }),
      ]),
    ];
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips links, including hrefs with parentheses", () => {
    const blocks = [
      paragraph([
        text("see "),
        {
          type: "link",
          href: "https://example.test/a(b)c",
          content: [text("docs")],
        },
        text(" for more"),
      ]),
    ];
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips bullet, numbered and check lists with nesting", () => {
    const blocks = [
      bullet(
        [text("one")],
        [
          bullet([text("one-a")]),
          bullet([text("one-b")], [numbered([text("deep")])]),
        ],
      ),
      bullet([text("two")]),
      numbered([text("first")]),
      numbered([text("second")]),
      checklist(true, [text("done")]),
      checklist(false, [text("todo")]),
    ];
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips quotes", () => {
    const blocks = [quote([text("To be or not to be")])];
    expect(noteBlocksToMarkdown(blocks)).toBe("> To be or not to be\n");
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips fenced code blocks with a language", () => {
    const blocks = [codeBlock("javascript", 'const a = 1;\nif (a) {\n  run();\n}')];
    const source = noteBlocksToMarkdown(blocks);
    expect(source).toBe("```javascript\nconst a = 1;\nif (a) {\n  run();\n}\n```\n");
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("chooses a longer fence when the code contains backticks", () => {
    const blocks = [codeBlock("text", "a ` b\n```\nc")];
    const source = noteBlocksToMarkdown(blocks);
    expect(source).toBe("````\na ` b\n```\nc\n````\n");
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips tables with cell alignment", () => {
    const blocks = [
      table(["Name", "Value"], ["left", "center"], [["alpha", "1"], ["beta", "2"]]),
    ];
    const source = noteBlocksToMarkdown(blocks);
    expect(source).toBe("| Name | Value |\n| --- | :---: |\n| alpha | 1 |\n| beta | 2 |\n");
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("round-trips images and dividers", () => {
    const blocks = [
      image("https://example.test/pic.png", "A picture"),
      divider(),
    ];
    expect(noteBlocksToMarkdown(blocks)).toBe(
      "![A picture](https://example.test/pic.png)\n---\n",
    );
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
  });

  it("escapes literal text that would otherwise become syntax", () => {
    const blocks = [
      paragraph([text("*not italic* and [x](y) and `backtick`")]),
      paragraph([text("# not a heading")]),
      paragraph([text("---")]),
    ];
    const source = noteBlocksToMarkdown(blocks);
    expect(stripIds(roundTrip(blocks))).toEqual(stripIds(blocks));
    expect(source).not.toContain("*not italic*");
  });

  it("serializes an empty document as an empty source", () => {
    expect(noteBlocksToMarkdown([])).toBe("");
  });
});

describe("note markdown parsing", () => {
  it("parses paragraphs with soft line breaks joined", () => {
    const blocks = noteMarkdownToBlocks("first line\nsecond line");
    expect(stripIds(blocks)).toEqual(stripIds([paragraph([text("first line second line")])]));
  });

  it("parses headings with closing hashes stripped", () => {
    const blocks = noteMarkdownToBlocks("## Title ##");
    expect(stripIds(blocks)).toEqual(stripIds([heading(2, [text("Title")])]));
  });

  it("parses nested emphasis and links inside list items", () => {
    const source = "- **bold** and [link](https://example.test) and `code`\n- second";
    const blocks = noteMarkdownToBlocks(source);
    expect(stripIds(blocks)).toEqual(
      stripIds([
        bullet([
          text("bold", { bold: true }),
          text(" and "),
          { type: "link", href: "https://example.test", content: [text("link")] },
          text(" and "),
          text("code", { code: true }),
        ]),
        bullet([text("second")]),
      ]),
    );
  });

  it("parses checklists with both states", () => {
    const blocks = noteMarkdownToBlocks("- [x] done\n- [ ] todo");
    expect(stripIds(blocks)).toEqual(
      stripIds([checklist(true, [text("done")]), checklist(false, [text("todo")])]),
    );
  });

  it("parses blockquotes, flattening inner structure into quote blocks", () => {
    const blocks = noteMarkdownToBlocks("> first\n> second\n>\n> - item");
    expect(stripIds(blocks)).toEqual(
      stripIds([quote([text("first second")]), quote([text("- item")])]),
    );
  });

  it("parses fenced code blocks preserving content and language", () => {
    const blocks = noteMarkdownToBlocks("```ts\nconst x: number = 1;\n```");
    expect(stripIds(blocks)).toEqual(
      stripIds([codeBlock("ts", "const x: number = 1;")]),
    );
  });

  it("parses tables with alignment and escaped pipes", () => {
    const blocks = noteMarkdownToBlocks(
      "| A | B |\n| :---: | ---: |\n| a \\| b | c |",
    );
    expect(stripIds(blocks)).toEqual(
      stripIds([table(["A", "B"], ["center", "right"], [["a | b", "c"]])]),
    );
  });

  it("parses standalone images as image blocks", () => {
    const blocks = noteMarkdownToBlocks("![alt](https://example.test/x.png)");
    expect(stripIds(blocks)).toEqual(
      stripIds([image("https://example.test/x.png", "alt")]),
    );
  });

  it("keeps unparseable-looking input as literal text", () => {
    const blocks = noteMarkdownToBlocks("\\*literal\\* and unmatched *");
    expect(stripIds(blocks)).toEqual(
      stripIds([paragraph([text("*literal* and unmatched *")])]),
    );
  });

  it("returns no blocks for empty or blank sources", () => {
    expect(noteMarkdownToBlocks("")).toEqual([]);
    expect(noteMarkdownToBlocks("   \n\n")).toEqual([]);
  });

  it("never treats javascript: image sources as images", () => {
    const blocks = noteMarkdownToBlocks("![x](javascript:alert(1))");
    expect(blocks.some((item) => item.type === "image")).toBe(false);
  });

  it("parses a whole document mixing many constructs", () => {
    const source = [
      "# Plan",
      "",
      "Paragraph with **bold** text.",
      "",
      "- item one",
      "  - nested",
      "- [ ] task",
      "",
      "> quoted",
      "",
      "```python",
      "print('hi')",
      "```",
      "",
      "| a | b |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");
    const blocks = noteMarkdownToBlocks(source);
    expect(stripIds(blocks)).toEqual(
      stripIds([
        heading(1, [text("Plan")]),
        paragraph([text("Paragraph with "), text("bold", { bold: true }), text(" text.")]),
        bullet([text("item one")], [bullet([text("nested")])]),
        checklist(false, [text("task")]),
        quote([text("quoted")]),
        codeBlock("python", "print('hi')"),
        table(["a", "b"], ["left", "left"], [["1", "2"]]),
      ]),
    );
  });

  it("parses safely, returning null instead of throwing on failure", () => {
    expect(parseNoteMarkdownSafe("# ok")).not.toBeNull();
    expect(parseNoteMarkdownSafe("")).toEqual([]);
    expect(
      parseNoteMarkdownSafe("# ok", {
        createId: () => {
          throw new Error("boom");
        },
      }),
    ).toBeNull();
  });
});

describe("note markdown loss detection", () => {
  it("reports nothing for fully representable content", () => {
    expect(
      noteMarkdownLossLabels([
        paragraph([text("hello", { bold: true })]),
        codeBlock("js", "x"),
        table(["a"], ["left"], [["b"]]),
      ]),
    ).toEqual([]);
  });

  it("reports unsupported formatting", () => {
    const labels = noteMarkdownLossLabels([
      paragraph([
        text("under", { underline: true }),
        text("colored", { textColor: "red" }),
        text("highlighted", { backgroundColor: "yellow" }),
      ]),
      block("paragraph", [text("centered")], { textAlignment: "center" }),
      block("toggleListItem", [text("toggle")], {}),
      block("video", [], { url: "https://example.test/v.mp4" }),
      block("columnList", [text("columns")], {}),
    ]);
    expect(labels).toEqual([
      "Text colors",
      "Highlight colors",
      "Underline",
      "Text alignment",
      "Column layouts",
      "Videos, audio and files",
      "Collapsible sections",
    ]);
  });
});

describe("safeNoteImageSource", () => {
  it("allows only renderable image sources", () => {
    expect(safeNoteImageSource("https://example.test/a.png")).toBe(
      "https://example.test/a.png",
    );
    expect(safeNoteImageSource("/api/images/image-1")).toBe("/api/images/image-1");
    expect(safeNoteImageSource("data:image/png;base64,abc")).toBe(
      "data:image/png;base64,abc",
    );
    expect(safeNoteImageSource("javascript:alert(1)")).toBeNull();
    expect(safeNoteImageSource("file:///etc/passwd")).toBeNull();
    expect(safeNoteImageSource("data:image/svg+xml,<svg></svg>")).toBeNull();
    expect(safeNoteImageSource("DATA:IMAGE/SVG+XML;base64,PHN2Zz4=")).toBeNull();
  });
});

describe("noteMarkdownImageLine", () => {
  it("builds an image reference from a file name and url", () => {
    expect(noteMarkdownImageLine("shot.png", "/api/images/image-1")).toBe(
      "![shot.png](/api/images/image-1)",
    );
  });

  it("escapes alt text so it can never break out of the brackets", () => {
    expect(noteMarkdownImageLine("a]b", "u")).toBe("![a b](u)");
    expect(noteMarkdownImageLine("a\nb", "u")).toBe("![a b](u)");
    expect(noteMarkdownImageLine("a\r\nb", "u")).toBe("![a b](u)");
  });

  it("round-trips through the block parser", () => {
    const line = noteMarkdownImageLine("shot.png", "https://example.test/a.png");
    const blocks = noteMarkdownToBlocks(line);
    expect(stripIds(blocks)).toEqual(
      stripIds([image("https://example.test/a.png", "shot.png")]),
    );
  });
});
