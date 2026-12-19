/**
 * BlockNote's default code block declares no `supportedLanguages`, so every
 * block stays plain text. The registry below fixes that; its keys are Shiki
 * grammar ids, doubling as picker values and highlighter language names.
 */

import {
  BlockNoteSchema,
  createCodeBlockSpec,
  defaultBlockSpecs,
} from "@blocknote/core";
import { SyntaxHighlightingExtension } from "@blocknote/core/extensions";
import { createBundledHighlighter } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { ThemeRegistration } from "shiki/core";

import type { NoteBlockRecord } from "@/lib/note-document";

export const NOTE_CODE_DEFAULT_LANGUAGE = "text";

/** Aliases power the markdown input rule (```js) and pasted `language-*` classes. */
export const NOTE_CODE_LANGUAGES: Record<
  string,
  { name: string; aliases?: string[] }
> = {
  text: { name: "Plain text" },
  javascript: { name: "JavaScript", aliases: ["js"] },
  typescript: { name: "TypeScript", aliases: ["ts"] },
  python: { name: "Python", aliases: ["py"] },
  json: { name: "JSON" },
  html: { name: "HTML" },
  css: { name: "CSS" },
  bash: { name: "Bash", aliases: ["sh", "shell"] },
  sql: { name: "SQL" },
  yaml: { name: "YAML", aliases: ["yml"] },
  markdown: { name: "Markdown", aliases: ["md"] },
  java: { name: "Java" },
  c: { name: "C" },
  cpp: { name: "C++", aliases: ["c++"] },
  csharp: { name: "C#", aliases: ["c#", "cs"] },
  go: { name: "Go" },
  rust: { name: "Rust", aliases: ["rs"] },
  php: { name: "PHP" },
  ruby: { name: "Ruby", aliases: ["rb"] },
  swift: { name: "Swift" },
  kotlin: { name: "Kotlin", aliases: ["kt"] },
  dockerfile: { name: "Dockerfile", aliases: ["docker"] },
  toml: { name: "TOML" },
  xml: { name: "XML" },
};

const noteCodeBlockBaseSpec = createCodeBlockSpec({
  defaultLanguage: NOTE_CODE_DEFAULT_LANGUAGE,
  supportedLanguages: NOTE_CODE_LANGUAGES,
});

/**
 * `parse` clamps unsupported languages because BlockNote's picker render
 * throws on them; JSON documents go through {@link normalizeNoteCodeLanguages}
 * instead.
 */
const NOTE_CODE_BLOCK_SPEC = {
  ...noteCodeBlockBaseSpec,
  implementation: {
    ...noteCodeBlockBaseSpec.implementation,
    parse: (element: HTMLElement) => {
      const props = noteCodeBlockBaseSpec.implementation.parse?.(element);
      if (
        props &&
        typeof props.language === "string" &&
        !Object.hasOwn(NOTE_CODE_LANGUAGES, props.language)
      ) {
        return { ...props, language: NOTE_CODE_DEFAULT_LANGUAGE };
      }
      return props;
    },
    render: function (
      this: ThisParameterType<
        NonNullable<
          (typeof noteCodeBlockBaseSpec)["implementation"]["render"]
        >
      >,
      ...args: Parameters<
        NonNullable<
          (typeof noteCodeBlockBaseSpec)["implementation"]["render"]
        >
      >
    ) {
      const result = noteCodeBlockBaseSpec.implementation.render!.call(
        this,
        ...args,
      );
      if (result?.contentDOM) {
        result.contentDOM.setAttribute("spellcheck", "false");
      }
      return result;
    },
  },
};

export const NOTE_SCHEMA = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: NOTE_CODE_BLOCK_SPEC,
  },
});

const NOTE_CODE_HIGHLIGHTER_LANGS = {
  javascript: () => import("@shikijs/langs/javascript"),
  typescript: () => import("@shikijs/langs/typescript"),
  python: () => import("@shikijs/langs/python"),
  json: () => import("@shikijs/langs/json"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
  bash: () => import("@shikijs/langs/bash"),
  sql: () => import("@shikijs/langs/sql"),
  yaml: () => import("@shikijs/langs/yaml"),
  markdown: () => import("@shikijs/langs/markdown"),
  java: () => import("@shikijs/langs/java"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  go: () => import("@shikijs/langs/go"),
  rust: () => import("@shikijs/langs/rust"),
  php: () => import("@shikijs/langs/php"),
  ruby: () => import("@shikijs/langs/ruby"),
  swift: () => import("@shikijs/langs/swift"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  toml: () => import("@shikijs/langs/toml"),
  xml: () => import("@shikijs/langs/xml"),
};

/**
 * Grammars tag variable declarations `variable.other.constant`, which the
 * GitHub themes color blue while references stay default, so an identifier
 * changed color between declaration and use. Dropping that scope keeps real
 * constants colored. The vendor theme is frozen, hence the clone.
 */
export function buildNoteCodeTheme(theme: ThemeRegistration): ThemeRegistration {
  const clone = structuredClone(theme);
  for (const key of ["tokenColors", "settings"] as const) {
    const entries = clone[key];
    if (!entries) continue;
    clone[key] = entries
      .map((entry) => {
        if (!entry.scope) return entry;
        const scopes = Array.isArray(entry.scope) ? entry.scope : [entry.scope];
        const remaining = scopes.filter(
          (scope) => scope !== "variable.other.constant",
        );
        if (remaining.length === scopes.length) return entry;
        if (remaining.length === 0) return null;
        return { ...entry, scope: remaining };
      })
      .filter((entry) => entry !== null);
  }
  return clone;
}

/**
 * BlockNote picks the theme pair by name (`/light/i`, `/dark/i`);
 * note-theme.css resolves the emitted `--shiki-*` variables.
 */
const NOTE_CODE_HIGHLIGHTER_THEMES = {
  "github-light": async () =>
    buildNoteCodeTheme((await import("@shikijs/themes/github-light")).default),
  "github-dark": async () =>
    buildNoteCodeTheme((await import("@shikijs/themes/github-dark")).default),
};

const noteCodeHighlighterFactory = createBundledHighlighter({
  langs: NOTE_CODE_HIGHLIGHTER_LANGS,
  themes: NOTE_CODE_HIGHLIGHTER_THEMES,
  // No WASM payload, and it supports every language above.
  engine: () => createJavaScriptRegexEngine(),
});

let noteCodeHighlighterPromise: ReturnType<
  typeof noteCodeHighlighterFactory
> | null = null;

export function createNoteCodeHighlighter() {
  noteCodeHighlighterPromise ??= noteCodeHighlighterFactory({
    themes: ["github-light", "github-dark"],
    langs: [],
  });
  return noteCodeHighlighterPromise;
}

export const NOTE_SYNTAX_HIGHLIGHTING = SyntaxHighlightingExtension({
  createHighlighter: () => createNoteCodeHighlighter(),
});

export function normalizeNoteCodeLanguages(
  blocks: NoteBlockRecord[],
): NoteBlockRecord[] {
  const normalize = (block: NoteBlockRecord): NoteBlockRecord => {
    if (block.type !== "codeBlock") {
      const normalizeNested = (nested: unknown): unknown =>
        Array.isArray(nested)
          ? nested.map((child) =>
              child && typeof child === "object" && !Array.isArray(child)
                ? normalize(child as NoteBlockRecord)
                : child,
            )
          : nested;
      const content = normalizeNested(block.content);
      const children = normalizeNested(block.children);
      if (content === block.content && children === block.children) return block;
      return {
        ...block,
        ...(block.content !== undefined ? { content } : {}),
        ...(block.children !== undefined ? { children } : {}),
      };
    }

    const props =
      block.props && typeof block.props === "object"
        ? (block.props as Record<string, unknown>)
        : null;
    const language =
      typeof props?.language === "string" &&
      Object.hasOwn(NOTE_CODE_LANGUAGES, props.language)
        ? props.language
        : NOTE_CODE_DEFAULT_LANGUAGE;
    if (props && props.language === language) return block;
    return { ...block, props: { ...(props ?? {}), language } };
  };

  return blocks.map(normalize);
}
