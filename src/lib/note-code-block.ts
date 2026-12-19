/**
 * Code block language support and syntax highlighting for the note editor.
 *
 * BlockNote ships an opt-in `SyntaxHighlightingExtension` (ProseMirror
 * decorations driven by prosemirror-highlight + Shiki). The default code
 * block spec already reports each block's `language` prop to the
 * highlighter, but it declares no `supportedLanguages`, so every code block
 * stays plain "text" and no language can be selected. This module supplies:
 *
 * - a supported-language registry whose keys are Shiki grammar ids, so they
 *   double as the language picker's values and the highlighter's language
 *   names,
 * - a code block spec with the registry wired in, whose `parse` clamps
 *   unknown languages (pasted HTML, synced documents) back to plain text —
 *   BlockNote's picker render throws for languages outside the registry,
 * - a Shiki highlighter composed of a small set of grammars that are lazily
 *   imported per language, so a grammar is only fetched the first time it
 *   is highlighted,
 * - a Shiki highlighter whose light/dark themes are normalized so variable
 *   declarations and references render in one consistent color, and
 * - the note schema and the highlighting extension instance for the editor.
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

/** The language stored on code blocks that are not highlighted. */
export const NOTE_CODE_DEFAULT_LANGUAGE = "text";

/**
 * The languages the code block picker offers. Keys are Shiki grammar ids so
 * the stored block prop can be highlighted directly; aliases power the
 * markdown input rule (```js) and pasted `language-*` classes.
 */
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
 * The note schema's code block: the default spec plus the language registry.
 * The wrapped `parse` keeps the editor from ever holding an unsupported
 * language (BlockNote's picker render would throw on it); JSON documents are
 * normalized separately via {@link normalizeNoteCodeLanguages}. The wrapped
 * `render` disables spellcheck on the code surface, so the browser never
 * underlines valid identifiers as if they were misspelled words.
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
        !(props.language in NOTE_CODE_LANGUAGES)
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

/** The note editor schema: default blocks with the code block above. */
export const NOTE_SCHEMA = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: NOTE_CODE_BLOCK_SPEC,
  },
});

/**
 * Grammars for every highlighted language, imported lazily so the browser
 * only fetches a grammar the first time that language is highlighted.
 */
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
 * A token theme adjusted for the note editor.
 *
 * The GitHub themes style the TextMate scope `variable.other.constant` blue.
 * The JavaScript/TypeScript grammars (and others) assign that scope to every
 * *variable declaration* identifier, while references to the same variable
 * get `variable.other.readwrite` (the default foreground) — so an identifier
 * changes color depending on whether it is being declared or referenced.
 *
 * Removing `variable.other.constant` from the theme's constant entry makes
 * declarations and references render in the same default foreground, in
 * every language whose grammar uses that scope, while genuinely constant
 * things (`constant`, `entity.name.constant`, `variable.other.enummember`,
 * `variable.language` — enum members, `undefined`, `true`, ...) keep their
 * color. The theme is deep-cloned so the frozen vendor object is untouched.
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
 * One light and one dark theme. BlockNote's highlighting extension picks the
 * light/dark theme pair by name (`/light/i`, `/dark/i`) and emits tokens
 * with `--shiki-light`/`--shiki-dark` color variables; note-theme.css
 * resolves them against the app's active color scheme.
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
  // The JavaScript regex engine needs no WASM payload and supports all of
  // the languages above; grammars load lazily through `loadLanguage`.
  engine: () => createJavaScriptRegexEngine(),
});

let noteCodeHighlighterPromise: ReturnType<
  typeof noteCodeHighlighterFactory
> | null = null;

/**
 * The Shiki highlighter for the note editor, created once and reused. Called
 * lazily by the syntax highlighting extension on the first highlighted code
 * block; the themes load then, while each language's grammar loads on first
 * use (BlockNote calls `loadLanguage` on the returned highlighter).
 */
export function createNoteCodeHighlighter() {
  noteCodeHighlighterPromise ??= noteCodeHighlighterFactory({
    themes: ["github-light", "github-dark"],
    langs: [],
  });
  return noteCodeHighlighterPromise;
}

/** Editor-wide syntax highlighting for plain-content blocks (code blocks). */
export const NOTE_SYNTAX_HIGHLIGHTING = SyntaxHighlightingExtension({
  createHighlighter: () => createNoteCodeHighlighter(),
});

/**
 * Clamp every code block's stored language to the supported registry, so a
 * persisted or synced document can never put an unsupported language into
 * the editor. Blocks already using a supported language are returned
 * unchanged.
 */
export function normalizeNoteCodeLanguages(
  blocks: NoteBlockRecord[],
): NoteBlockRecord[] {
  const normalize = (block: NoteBlockRecord): NoteBlockRecord => {
    if (block.type !== "codeBlock") {
      const content = Array.isArray(block.content)
        ? block.content.map((child) =>
            child && typeof child === "object" && !Array.isArray(child)
              ? normalize(child as NoteBlockRecord)
              : child,
          )
        : block.content;
      if (content === block.content) return block;
      return { ...block, content };
    }

    const props =
      block.props && typeof block.props === "object"
        ? (block.props as Record<string, unknown>)
        : null;
    const language =
      typeof props?.language === "string" &&
      props.language in NOTE_CODE_LANGUAGES
        ? props.language
        : NOTE_CODE_DEFAULT_LANGUAGE;
    if (props && props.language === language) return block;
    return { ...block, props: { ...(props ?? {}), language } };
  };

  return blocks.map(normalize);
}
