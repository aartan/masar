import { describe, expect, it } from "vitest";

import githubDark from "@shikijs/themes/github-dark";
import githubLight from "@shikijs/themes/github-light";

import {
  NOTE_CODE_DEFAULT_LANGUAGE,
  NOTE_CODE_LANGUAGES,
  buildNoteCodeTheme,
  createNoteCodeHighlighter,
  normalizeNoteCodeLanguages,
} from "@/lib/note-code-block";
import type { NoteBlockRecord } from "@/lib/note-document";

describe("note code block languages", () => {
  it("registers plain text and at least a handful of real languages", () => {
    expect(NOTE_CODE_LANGUAGES.text?.name).toBeDefined();
    for (const language of [
      "javascript",
      "typescript",
      "python",
      "json",
      "html",
      "css",
    ]) {
      expect(NOTE_CODE_LANGUAGES[language]?.name).toBeDefined();
    }
  });

  it("keeps supported languages unchanged", () => {
    const blocks: NoteBlockRecord[] = [
      { type: "paragraph", content: [] },
      {
        type: "codeBlock",
        props: { language: "javascript" },
        content: [{ type: "text", text: "const x = 1;", styles: {} }],
      },
    ];
    expect(normalizeNoteCodeLanguages(blocks)).toEqual(blocks);
  });

  it("clamps unknown languages to plain text", () => {
    const blocks: NoteBlockRecord[] = [
      { type: "codeBlock", props: { language: "coffeescript" }, content: [] },
    ];
    const [normalized] = normalizeNoteCodeLanguages(blocks);
    expect(normalized).toEqual({
      type: "codeBlock",
      props: { language: NOTE_CODE_DEFAULT_LANGUAGE },
      content: [],
    });
  });

  it("clamps missing or non-string language props", () => {
    const blocks: NoteBlockRecord[] = [
      { type: "codeBlock", props: {}, content: [] },
      { type: "codeBlock", content: [] },
      { type: "codeBlock", props: { language: 42 }, content: [] },
    ];
    for (const normalized of normalizeNoteCodeLanguages(blocks)) {
      expect(
        normalized.props &&
          typeof normalized.props === "object" &&
          (normalized.props as Record<string, unknown>).language,
      ).toBe(NOTE_CODE_DEFAULT_LANGUAGE);
    }
  });

  it("walks nested blocks inside column lists", () => {
    const blocks: NoteBlockRecord[] = [
      {
        type: "columnList",
        content: [
          {
            type: "column",
            content: [
              {
                type: "codeBlock",
                props: { language: "lolcode" },
                content: [],
              },
            ],
          },
        ],
      },
    ];
    const [normalized] = normalizeNoteCodeLanguages(blocks);
    const columnList = normalized as {
      content?: Array<{ content?: Array<{ props?: { language?: unknown } }> }>;
    };
    const codeBlock = columnList.content?.[0]?.content?.[0];
    expect(codeBlock?.props?.language).toBe(NOTE_CODE_DEFAULT_LANGUAGE);
  });

  it("leaves non-code blocks untouched, including unknown fields", () => {
    const blocks: NoteBlockRecord[] = [
      { type: "paragraph", props: { language: "not-a-real-prop" }, content: [] },
      { type: "image", props: { url: "/api/images/image-1" } },
    ];
    expect(normalizeNoteCodeLanguages(blocks)).toEqual(blocks);
  });
});

describe("note code theme normalization", () => {
  it("stops styling variable declarations apart from references", () => {
    for (const theme of [githubLight, githubDark]) {
      const built = buildNoteCodeTheme(theme);
      const scopes = (built.tokenColors ?? []).flatMap((entry) =>
        entry.scope ? (Array.isArray(entry.scope) ? entry.scope : [entry.scope]) : [],
      );
      // The declaration-site scope is gone everywhere...
      expect(scopes).not.toContain("variable.other.constant");
      // ...while the genuinely constant scopes keep their shared color.
      for (const scope of [
        "constant",
        "entity.name.constant",
        "variable.other.enummember",
        "variable.language",
      ]) {
        expect(scopes).toContain(scope);
      }
    }
  });

  it("clones the theme and leaves unrelated entries untouched", () => {
    const built = buildNoteCodeTheme(githubLight);
    expect(built).not.toBe(githubLight);
    expect(built.tokenColors).not.toBe(githubLight.tokenColors);
    // The frozen vendor theme never gains a modification.
    expect(
      (githubLight.tokenColors ?? []).flatMap((entry) =>
        entry.scope ? (Array.isArray(entry.scope) ? entry.scope : [entry.scope]) : [],
      ),
    ).toContain("variable.other.constant");
    // An entry that does not mention the scope is preserved as-is.
    const keywordEntry = (built.tokenColors ?? []).find((entry) => {
      const scopes = entry.scope ? (Array.isArray(entry.scope) ? entry.scope : [entry.scope]) : [];
      return scopes.includes("keyword");
    });
    expect(keywordEntry).toBeDefined();
  });
});

describe("note code highlighter colors", () => {
  it("colors a variable's declaration and references identically", async () => {
    const highlighter = await createNoteCodeHighlighter();
    await highlighter.loadLanguage("javascript");
    const tokens = highlighter
      .codeToTokens(
        `const value = 42;\nvalue + value;\nconst missing = undefined;`,
        {
          lang: "javascript",
          themes: { light: "github-light", dark: "github-dark" },
        },
      )
      .tokens.flat();

    // Shiki merges same-styled runs, so "value" may share a token with
    // surrounding whitespace — match by content instead. Styles are
    // objects; compare their serialized form.
    const variableTokens = tokens.filter((token) =>
      token.content.includes("value"),
    );
    expect(variableTokens.length).toBeGreaterThanOrEqual(2);
    const variableStyles = new Set(
      variableTokens.map((token) => JSON.stringify(token.htmlStyle)),
    );
    expect(variableStyles.size).toBe(1);

    // Real constants keep a color of their own.
    const constantToken = tokens.find(
      (token) => token.content === "undefined",
    );
    expect(constantToken?.htmlStyle).toBeDefined();
    expect(JSON.stringify(constantToken?.htmlStyle)).not.toBe(
      [...variableStyles][0],
    );
  });

  it("highlights representative snippets across supported languages", async () => {
    const highlighter = await createNoteCodeHighlighter();
    const samples = {
      python: `def greet(name):\n    return "hi " + name`,
      rust: `fn main() {\n    let total = 0;\n    println!("{}", total);\n}`,
      sql: `SELECT id, name FROM users WHERE age > 18;`,
      bash: `#!/bin/bash\nname="world"\necho "hello $name"`,
    } as const;
    for (const [language, code] of Object.entries(samples)) {
      const lang = language as keyof typeof samples;
      await highlighter.loadLanguage(lang);
      const tokens = highlighter
        .codeToTokens(code, {
          lang,
          themes: { light: "github-light", dark: "github-dark" },
        })
        .tokens.flat();
      // At least one token carries a non-default theme color.
      const styles = new Set(
        tokens.map((token) => token.htmlStyle).filter(Boolean),
      );
      expect(styles.size, language).toBeGreaterThan(1);
    }
  });
});
