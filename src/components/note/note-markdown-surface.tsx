import * as React from "react";

import { Eye, ImagePlus, PencilLine, Type } from "lucide-react";

import { NoteMarkdownPreview } from "@/components/note/note-markdown-preview";
import {
  NoteToolbarButton,
  NoteWidthIcon,
} from "@/components/note/note-toolbar";
import { IMAGE_ACCEPT } from "@/lib/image-file";
import { NOTE_WIDTH_CLASSES, type NoteWidth } from "@/lib/use-note-width";
import { cn } from "@/lib/utils";

/**
 * The markdown authoring surface: a toolbar with the Edit/Preview toggle,
 * the image picker and the shared note-width controls, plus either the raw
 * source textarea (Edit) or the rendered preview (Preview).
 *
 * The textarea always holds the exact stored source; switching between Edit
 * and Preview is pure view state and never fires a change event, so no save
 * ever happens just from looking at the preview. The rich document stays
 * stored untouched underneath.
 */

export interface NoteMarkdownSurfaceHandle {
  /**
   * Insert text into the raw source at the current caret position (replacing
   * any selection), switching to the Edit view first. Falls back to appending
   * when the textarea is not mounted. Routes the result through `onChange`,
   * so the insertion flows through the normal autosave path.
   */
  insertTextAtCaret(text: string): void;
}

export interface NoteMarkdownSurfaceProps {
  source: string;
  readOnly: boolean;
  noteWidth: NoteWidth;
  onNoteWidthChange: (width: NoteWidth) => void;
  onChange: (source: string) => void;
  onSwitchToRich: () => void;
  /** Upload a picked image file; the caller inserts the reference on success. */
  onInsertImage?: (file: File) => void;
  /** Focus the source for a brand-new empty note, like the rich editor. */
  autoFocusEmpty: boolean;
}

export const NoteMarkdownSurface = React.forwardRef<
  NoteMarkdownSurfaceHandle,
  NoteMarkdownSurfaceProps
>(function NoteMarkdownSurface(
  {
    source,
    readOnly,
    noteWidth,
    onNoteWidthChange,
    onChange,
    onSwitchToRich,
    onInsertImage,
    autoFocusEmpty,
  },
  ref,
) {
  const [view, setView] = React.useState<"edit" | "preview">(() =>
    readOnly ? "preview" : "edit",
  );
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = React.useRef<HTMLInputElement | null>(null);
  const sourceRef = React.useRef(source);
  sourceRef.current = source;

  React.useImperativeHandle(
    ref,
    () => ({
      insertTextAtCaret(text: string) {
        setView("edit");
        const element = textareaRef.current;
        if (!element) {
          // The textarea is not mounted (Preview view or not yet rendered):
          // append the reference to the source instead.
          const current = sourceRef.current;
          const prefix =
            current === "" || current.endsWith("\n") ? "" : "\n";
          onChange(current + prefix + text);
          return;
        }
        const start = element.selectionStart ?? element.value.length;
        const end = element.selectionEnd ?? start;
        const before = element.value.slice(0, start);
        const after = element.value.slice(end);
        // Keep the reference on its own line, like the serializer emits it.
        const prefix = before === "" || before.endsWith("\n") ? "" : "\n";
        const suffix = after === "" || after.startsWith("\n") ? "" : "\n";
        const next = before + prefix + text + suffix + after;
        const caret = start + prefix.length + text.length;
        onChange(next);
        window.requestAnimationFrame(() => {
          element.focus();
          element.setSelectionRange(caret, caret);
        });
      },
    }),
    [onChange],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="masar-note-toolbar shrink-0 border-b border-border/60 bg-background/65">
        <div
          className="masar-note-toolbar-scroll"
          role="toolbar"
          aria-label="Markdown editing"
          aria-orientation="horizontal"
        >
          <div
            className="masar-note-mode-toggle"
            role="group"
            aria-label="Markdown view"
          >
            <button
              type="button"
              className="masar-note-mode-toggle-button"
              aria-pressed={view === "edit"}
              data-selected={view === "edit" || undefined}
              onClick={() => setView("edit")}
            >
              <PencilLine className="size-3.5" aria-hidden="true" />
              Edit
            </button>
            <button
              type="button"
              className="masar-note-mode-toggle-button"
              aria-pressed={view === "preview"}
              data-selected={view === "preview" || undefined}
              onClick={() => setView("preview")}
            >
              <Eye className="size-3.5" aria-hidden="true" />
              Preview
            </button>
          </div>

          <span className="masar-note-toolbar-divider" aria-hidden="true" />

          <div
            className="masar-note-toolbar-group"
            role="group"
            aria-label="Note width"
          >
            {(
              [
                ["narrow", "Narrow"],
                ["standard", "Standard"],
                ["wide", "Wide"],
              ] as const
            ).map(([width, label]) => (
              <button
                key={width}
                type="button"
                className="masar-note-toolbar-button masar-note-toolbar-width-button"
                aria-label={`${label} note width`}
                aria-pressed={noteWidth === width}
                data-selected={noteWidth === width || undefined}
                onClick={() => onNoteWidthChange(width)}
              >
                <NoteWidthIcon width={width} />
              </button>
            ))}
          </div>

          {!readOnly && onInsertImage && (
            <>
              <span className="masar-note-toolbar-divider" aria-hidden="true" />
              <div
                className="masar-note-toolbar-group"
                role="group"
                aria-label="Insert content"
              >
                <button
                  type="button"
                  className="masar-note-toolbar-button"
                  aria-label="Insert image"
                  onClick={() => imageInputRef.current?.click()}
                >
                  <ImagePlus />
                </button>
                <input
                  ref={imageInputRef}
                  className="masar-note-image-input"
                  type="file"
                  accept={IMAGE_ACCEPT}
                  aria-label="Choose an image"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) onInsertImage(file);
                  }}
                />
              </div>
            </>
          )}

          {!readOnly && (
            <>
              <span className="masar-note-toolbar-divider" aria-hidden="true" />
              <div
                className="masar-note-toolbar-group"
                role="group"
                aria-label="Rich text"
              >
                <NoteToolbarButton
                  label="Switch to rich text"
                  onClick={onSwitchToRich}
                >
                  <Type />
                </NoteToolbarButton>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "masar-note-content mx-auto h-full w-full px-3 py-3 sm:px-4 sm:py-4",
            NOTE_WIDTH_CLASSES[noteWidth],
          )}
        >
          {view === "edit" ? (
            <textarea
              ref={textareaRef}
              className="masar-note-markdown-editor"
              aria-label="Markdown source"
              placeholder="Write in Markdown…"
              value={source}
              readOnly={readOnly}
              spellCheck={false}
              autoFocus={autoFocusEmpty && !readOnly && source === ""}
              onChange={(event) => onChange(event.currentTarget.value)}
            />
          ) : (
            <NoteMarkdownPreview source={source} />
          )}
        </div>
      </div>
    </div>
  );
});
