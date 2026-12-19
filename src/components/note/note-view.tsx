import * as React from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, FileWarning } from "lucide-react";
import { toast } from "sonner";
import { BlockNoteEditor, type PartialBlock } from "@blocknote/core";
import { en } from "@blocknote/core/locales";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import "./note-theme.css";

import { BoardSettingsDialog } from "@/components/board/board-dialogs";
import { PageSurface } from "@/components/layout/page-surface";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { useTheme } from "@/components/theme-provider";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ImageUploadDock } from "@/components/shared/image-upload-dock";
import { Button } from "@/components/ui/button";
import { NoteEditorSession } from "@/components/note/note-editor-session";
import { NoteHeader } from "@/components/note/note-header";
import {
  NoteMarkdownSurface,
  type NoteMarkdownSurfaceHandle,
} from "@/components/note/note-markdown-surface";
import { api, errorMessage } from "@/lib/client-api";
import { IMAGE_ACCEPT } from "@/lib/image-file";
import {
  NOTE_SCHEMA,
  NOTE_SYNTAX_HIGHLIGHTING,
  normalizeNoteCodeLanguages,
} from "@/lib/note-code-block";
import { parseNoteDocument, type NoteBlockRecord } from "@/lib/note-document";
import {
  hasFileDrag,
  insertDroppedNoteImages,
  isNoteEditorTarget,
} from "@/lib/note-image-drop";
import {
  noteBlocksToMarkdown,
  noteMarkdownImageLine,
  noteMarkdownLossLabels,
  parseNoteMarkdownSafe,
} from "@/lib/note-markdown";
import {
  registerEmbeddedNoteImages,
  retryEmbeddedNoteImages,
} from "@/lib/note-image-retry";
import { useDelayedLoading } from "@/lib/use-delayed-loading";
import { useNoteAutosave } from "@/lib/use-note-autosave";
import { useNoteDocument } from "@/lib/use-note-document";
import { useNoteImages, uploadNoteImage } from "@/lib/use-note-images";
import { useNoteSync } from "@/lib/use-note-sync";
import { useNoteWidth } from "@/lib/use-note-width";
import { useOnline } from "@/lib/use-online";
import type { ImageUploadItem } from "@/lib/use-image-uploads";
import type { BoardSummary, NoteFormat } from "@/lib/types";

export function NoteView({ board: initialBoard }: { board: BoardSummary }) {
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { projects, refresh, imageStorage } = useWorkspace();
  const [board, setBoard] = React.useState(initialBoard);
  const readOnly =
    projects.find((project) => project.id === board.projectId)?.archived ?? false;

  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [noteWidth, setNoteWidth] = useNoteWidth();
  const [outlineOpen, setOutlineOpen] = React.useState(false);
  const online = useOnline();

  const [editor, setEditor] = React.useState<BlockNoteEditor | null>(null);
  const editorRef = React.useRef<BlockNoteEditor | null>(null);
  const pageRef = React.useRef<HTMLDivElement | null>(null);
  /** True while the loaded content started empty (brand-new note). */
  const [noteIsEmpty, setNoteIsEmpty] = React.useState(false);

  /** The note's authoring format, adopted from the loaded content. */
  const [format, setFormat] = React.useState<NoteFormat>("rich");
  /** The raw markdown source while the note is in markdown mode. */
  const [markdownSource, setMarkdownSource] = React.useState("");
  const markdownSurfaceRef = React.useRef<NoteMarkdownSurfaceHandle | null>(null);
  /** Files behind markdown upload dock items, kept for retries. */
  const markdownUploadFilesRef = React.useRef(new Map<string, File>());
  const markdownUploadSequenceRef = React.useRef(0);
  /** The board the markdown image upload was requested for. */
  const boardIdRef = React.useRef(board.id);
  boardIdRef.current = board.id;
  /** A rich document to mount the editor from instead of the persisted one. */
  const richOverrideRef = React.useRef<{
    document: string;
    updatedAt: string | null;
  } | null>(null);
  /** The document adoption has run for the currently loaded board. */
  const documentAdoptedRef = React.useRef(false);
  /** The export prepared for a pending rich -> markdown switch. */
  const markdownSwitchRef = React.useRef<string | null>(null);
  const [markdownLosses, setMarkdownLosses] = React.useState<string[]>([]);
  const [markdownConfirmOpen, setMarkdownConfirmOpen] = React.useState(false);

  React.useEffect(() => {
    setBoard(initialBoard);
  }, [initialBoard]);

  const document = useNoteDocument(board.id);
  const autosave = useNoteAutosave({ boardId: board.id, readOnly });
  const { uploadFile, uploads } = useNoteImages(board.id, editorRef, {
    imageStorageAvailable: imageStorage,
  });

  const applyRemoteMarkdown = React.useCallback((source: string) => {
    editorRef.current = null;
    setEditor(null);
    setOutlineOpen(false);
    setMarkdownSource(source);
    setNoteIsEmpty(source === "");
    setFormat("markdown");
  }, []);

  const applyRemoteRich = React.useCallback((document: string) => {
    richOverrideRef.current = { document, updatedAt: null };
    setMarkdownSource("");
    setFormat("rich");
  }, []);

  useNoteSync({
    boardId: board.id,
    format,
    editor,
    autosave,
    onApplyMarkdown: applyRemoteMarkdown,
    onApplyRemoteRich: applyRemoteRich,
  });

  /** Embedded images already registered as local-only dock items. */
  const embeddedRegisteredRef = React.useRef(new Set<string>());
  const embeddedRegistrationRef = React.useRef(false);

  /**
   * BlockNote only accepts file drops on the editable element itself. The
   * surrounding margins and the blank space below the document would reject
   * the drop, so the note surface handles files dropped outside the editor.
   */
  const handleNoteDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!editor || readOnly) return;
    if (isNoteEditorTarget(editor, event.target)) return;
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleNoteDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!editor || readOnly) return;
    if (isNoteEditorTarget(editor, event.target)) return;

    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;

    event.preventDefault();
    void insertDroppedNoteImages({
      editor,
      files,
      point: { clientX: event.clientX, clientY: event.clientY },
    }).catch((error: unknown) => {
      toast.error("Could not add image", { description: errorMessage(error) });
    });
  };

  const showLoading = useDelayedLoading(
    editor === null && document.state.status === "loading",
  );

  // Reset the editor whenever the board changes so a stale instance (or an
  // in-flight response from the previous board) never feeds the new note.
  React.useEffect(() => {
    editorRef.current = null;
    setEditor(null);
    setOutlineOpen(false);
    setNoteIsEmpty(false);
    setFormat("rich");
    setMarkdownSource("");
    richOverrideRef.current = null;
    documentAdoptedRef.current = false;
    markdownSwitchRef.current = null;
    setMarkdownConfirmOpen(false);
    embeddedRegisteredRef.current.clear();
    embeddedRegistrationRef.current = false;
  }, [board.id]);

  /**
   * Adopt the loaded content once per board: markdown notes hand their raw
   * source to the surface (and continue any interrupted save), rich notes
   * wait for the editor creation effect below.
   */
  React.useEffect(() => {
    if (document.state.status !== "ready") return;
    if (document.state.boardId !== board.id) return;
    if (documentAdoptedRef.current) return;
    documentAdoptedRef.current = true;

    if (document.state.format === "markdown") {
      const source =
        document.state.adoptedPending?.content ?? document.state.markdown ?? "";
      setMarkdownSource(source);
      setNoteIsEmpty(source === "");
      setFormat("markdown");
      autosave.setSavedMarkdown(source, document.state.updatedAt);
      if (document.state.adoptedPending) {
        autosave.adoptAndFlush(
          "markdown",
          document.state.adoptedPending.content,
        );
      } else {
        autosave.markSaved();
      }
    } else {
      setFormat("rich");
    }
  }, [autosave, board.id, document.state]);

  /**
   * Surface images that were persisted as embedded data URLs. In a premium
   * workspace they are only local copies; the dock offers a retry that
   * uploads them to R2 and rewrites the blocks.
   */
  React.useEffect(() => {
    if (embeddedRegistrationRef.current) return;
    if (!editor || !imageStorage || readOnly) return;
    embeddedRegistrationRef.current = true;
    registerEmbeddedNoteImages(editor, uploads, embeddedRegisteredRef.current);
  }, [editor, imageStorage, readOnly, uploads]);

  /**
   * Upload an image picked from the markdown surface and insert its markdown
   * reference at the caret once it is stored. Reuses the exact rich-mode
   * upload path (R2 in premium, embedded data URLs in the free workspace)
   * and the shared progress dock; the inserted reference saves through the
   * normal autosave flow like any other edit.
   */
  const insertMarkdownImage = React.useCallback(
    async (file: File, existingId?: string) => {
      const targetBoardId = boardIdRef.current;
      const id =
        existingId ??
        `markdown-${Date.now()}-${++markdownUploadSequenceRef.current}`;
      markdownUploadFilesRef.current.set(id, file);
      if (existingId === undefined) {
        uploads.start({ id, name: file.name || "Image" });
      }
      uploads.update(id, { phase: "uploading", progress: null });
      let storedInCloud = false;
      try {
        const url = await uploadNoteImage(targetBoardId, file, {
          imageStorageAvailable: imageStorage,
          onStoredInCloud: (stored) => {
            storedInCloud = stored;
          },
          onProgress: (progress) => {
            if (progress.phase === "uploading") {
              uploads.update(id, {
                phase: "uploading",
                progress: progress.fraction,
              });
            } else if (progress.phase === "processing") {
              uploads.update(id, { phase: "processing", progress: null });
            } else {
              uploads.update(id, { phase: "saving", progress: null });
            }
          },
        });

        markdownUploadFilesRef.current.delete(id);
        if (storedInCloud) {
          uploads.finish(id, "done", { autoDismissMs: 3_000 });
        } else {
          uploads.finish(id, "local", {
            message: imageStorage
              ? "Cloud upload failed. Stored on this device."
              : "Stored on this device",
            retryable: imageStorage,
            autoDismissMs: imageStorage ? undefined : 4_000,
          });
        }

        // Insert only when the note that requested the upload is still open.
        if (boardIdRef.current === targetBoardId) {
          markdownSurfaceRef.current?.insertTextAtCaret(
            noteMarkdownImageLine(file.name, url),
          );
        }
      } catch (error) {
        uploads.finish(id, "failed", {
          message: errorMessage(error),
          retryable: Boolean(imageStorage),
        });
        // The file stays registered so the dock can retry the upload.
      }
    },
    [imageStorage, uploads],
  );

  const handleUploadRetry = React.useCallback(
    (item: ImageUploadItem) => {
      // Markdown uploads keep their file for the retry and re-run the same
      // upload-and-insert flow against the remembered dock item.
      const markdownFile = markdownUploadFilesRef.current.get(item.id);
      if (markdownFile) {
        void insertMarkdownImage(markdownFile, item.id);
        return;
      }

      const instance = editorRef.current;
      if (!instance || !imageStorage) return;
      if (item.phase !== "local" && item.phase !== "failed") return;
      void retryEmbeddedNoteImages({
        editor: instance,
        boardId: board.id,
        uploads,
      }).catch((error: unknown) => {
        toast.error("Could not upload image", {
          description: errorMessage(error),
        });
      });
    },
    [board.id, imageStorage, uploads, insertMarkdownImage],
  );

  /**
   * Focus the title of a brand-new empty note so writing can start
   * immediately. Existing notes are left untouched: opening one must not
   * steal focus, place an invisible caret at the end of a long document or
   * jump its scroll position. BlockNoteView mounts the editor
   * asynchronously, so retry briefly until the editor DOM exists.
   */
  React.useEffect(() => {
    if (!editor || readOnly || !noteIsEmpty) return;
    let cancelled = false;
    const attempt = (remaining: number) => {
      if (cancelled) return;
      const element = editor.domElement;
      if (element) {
        // A click may have focused and positioned the editor while the DOM
        // was mounting; never override that user intent.
        const active = window.document.activeElement;
        if (active && element.contains(active)) return;
        const firstBlock = editor.document[0];
        if (firstBlock) editor.setTextCursorPosition(firstBlock, "end");
        editor.focus();
        return;
      }
      if (remaining > 0) {
        window.setTimeout(() => attempt(remaining - 1), 20);
      }
    };
    attempt(25);
    return () => {
      cancelled = true;
    };
  }, [editor, readOnly, noteIsEmpty]);

  /**
   * Cmd/Ctrl+S is muscle memory in a note editor. Autosave already persists
   * changes, so this shortcut simply flushes the pending save immediately
   * (and retries a failed one) instead of opening the browser's save dialog.
   */
  const getSaveLoop = autosave.loop;
  React.useEffect(() => {
    if (readOnly) return;
    const handleSaveShortcut = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "s" ||
        event.isComposing
      ) {
        return;
      }
      event.preventDefault();
      getSaveLoop()?.flush();
    };
    window.addEventListener("keydown", handleSaveShortcut);
    return () => window.removeEventListener("keydown", handleSaveShortcut);
  }, [getSaveLoop, readOnly]);

  // Create the rich editor once the content for the current board is ready.
  const { setSavedDocument, adoptAndFlush, markSaved } = autosave;
  React.useEffect(() => {
    if (format !== "rich") return;
    if (document.state.status !== "ready") return;
    if (document.state.boardId !== board.id) return;
    if (document.state.format !== "rich" && !richOverrideRef.current) return;
    if (editorRef.current) return;

    const override = richOverrideRef.current;
    richOverrideRef.current = null;

    autosave.setSavedDocument(
      override?.document ?? document.state.persistedDocument,
      override === null ? document.state.updatedAt : null,
    );

    const initialSource = override?.document ?? document.state.hydratedDocument;
    const initialBlocks = normalizeNoteCodeLanguages(
      parseNoteDocument(initialSource) ?? [],
    ) as unknown as PartialBlock[];
    const empty = initialBlocks.length === 0;
    const instance = BlockNoteEditor.create({
      schema: NOTE_SCHEMA,
      extensions: [NOTE_SYNTAX_HIGHLIGHTING],
      initialContent: empty
        ? [{ type: "heading", props: { level: 1 } }]
        : initialBlocks,
      uploadFile: uploadFile,
      dictionary: {
        ...en,
        placeholders: {
          ...en.placeholders,
          default: "",
          emptyDocument: "",
          // A brand-new note invites its title, like Apple Notes; notes that
          // already have content label empty headings as headings.
          heading: empty ? "Title" : "Heading",
        },
      },
    });
    editorRef.current = instance;
    setEditor(instance);
    setNoteIsEmpty(empty);
    if (override !== null) {
      // A format switch already persisted this document through the loop.
      markSaved();
      return;
    }
    // Continue the interrupted save so the pending document reaches the
    // database. A clean load is already fully persisted: confirm it.
    if (document.state.adoptedPending) {
      adoptAndFlush("rich", document.state.adoptedPending.content);
    } else {
      markSaved();
    }
  }, [
    autosave,
    board.id,
    document.state,
    format,
    setSavedDocument,
    adoptAndFlush,
    markSaved,
    uploadFile,
  ]);

  /**
   * BlockNote's file block uses a wildcard in its hidden picker. The upload
   * callback rejects non-images, but restricting the picker as well gives
   * immediate feedback and keeps unsupported files out of the dialog.
   */
  React.useEffect(() => {
    const container = pageRef.current;
    if (!container) return;
    const applyAccept = () => {
      container
        .querySelectorAll<HTMLInputElement>('input[type="file"]')
        .forEach((input) => {
          if (input.accept !== IMAGE_ACCEPT) input.accept = IMAGE_ACCEPT;
        });
    };
    applyAccept();
    const observer = new MutationObserver(applyAccept);
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["accept", "type"],
    });
    return () => observer.disconnect();
  }, []);

  /**
   * Switch the note to markdown mode. The current blocks are exported to a
   * markdown source and the format switch is persisted immediately; the rich
   * document in storage is left untouched. A confirm dialog warns first when
   * the note uses formatting markdown cannot keep.
   */
  const switchToMarkdown = React.useCallback(
    (source: string) => {
      autosave.switchFormat("markdown", source);
      editorRef.current = null;
      setEditor(null);
      setOutlineOpen(false);
      setMarkdownSource(source);
      setNoteIsEmpty(source === "");
      setFormat("markdown");
    },
    [autosave],
  );

  const requestSwitchToMarkdown = React.useCallback(() => {
    const instance = editorRef.current;
    if (!instance || readOnly) return;
    const blocks = instance.document as unknown as NoteBlockRecord[];
    const source = noteBlocksToMarkdown(blocks);
    const losses = noteMarkdownLossLabels(blocks);
    markdownSwitchRef.current = source;
    if (losses.length > 0) {
      setMarkdownLosses(losses);
      setMarkdownConfirmOpen(true);
      return;
    }
    switchToMarkdown(source);
  }, [readOnly, switchToMarkdown]);

  const confirmSwitchToMarkdown = React.useCallback(() => {
    const source = markdownSwitchRef.current;
    markdownSwitchRef.current = null;
    setMarkdownConfirmOpen(false);
    if (source !== null) switchToMarkdown(source);
  }, [switchToMarkdown]);

  /**
   * Switch the note back to rich text. The markdown source is parsed into
   * blocks and persisted as the rich document. When parsing fails the switch
   * is refused and the source stays intact — never an empty note.
   */
  const switchToRichText = React.useCallback(() => {
    const blocks = parseNoteMarkdownSafe(markdownSource);
    if (blocks === null) {
      toast.error("Could not switch back to rich text", {
        description:
          "The Markdown source could not be read. It was left unchanged.",
      });
      return;
    }
    const imported = JSON.stringify(blocks);
    richOverrideRef.current = { document: imported, updatedAt: null };
    autosave.switchFormat("rich", imported);
    setMarkdownSource("");
    setNoteIsEmpty(blocks.length === 0);
    setFormat("rich");
  }, [autosave, markdownSource]);

  const handleMarkdownChange = React.useCallback(
    (source: string) => {
      setMarkdownSource(source);
      autosave.handleMarkdownChange(source);
    },
    [autosave],
  );

  async function deleteBoard() {
    try {
      await api(`/api/boards/${board.id}`, { method: "DELETE" });
      setDeleteOpen(false);
      void refresh();
      navigate("/");
    } catch (error) {
      toast.error("Could not delete this note", {
        description: errorMessage(error),
      });
    }
  }

  if (document.state.status === "malformed") {
    return (
      <NoteLoadError
        icon={<FileWarning className="size-5" />}
        title="This note could not be read"
        message="The saved content is damaged or not a valid note. It was left untouched to keep it safe."
        actionLabel="Retry"
        onAction={document.retry}
      />
    );
  }

  if (document.state.status === "error") {
    return (
      <NoteLoadError
        icon={<AlertTriangle className="size-5" />}
        title="Could not load this note"
        message={document.state.message}
        actionLabel="Retry"
        onAction={document.retry}
      />
    );
  }

  return (
    <>
      <PageSurface
        ref={pageRef}
        onDragEnter={handleNoteDragOver}
        onDragOver={handleNoteDragOver}
        onDrop={handleNoteDrop}
        className={`masar-note relative flex h-full flex-col${noteIsEmpty ? " masar-note-empty" : ""}`}
      >
        <NoteHeader
          board={board}
          readOnly={readOnly}
          status={autosave.status}
          lastSavedAt={autosave.lastSavedAt}
          offline={!online}
          outlineOpen={outlineOpen}
          hideOutline={format === "markdown"}
          onToggleOutline={() => setOutlineOpen((open) => !open)}
          onRetry={autosave.retry}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        {format === "markdown" ? (
          <NoteMarkdownSurface
            ref={markdownSurfaceRef}
            source={markdownSource}
            readOnly={readOnly}
            noteWidth={noteWidth}
            onNoteWidthChange={setNoteWidth}
            onChange={handleMarkdownChange}
            onSwitchToRich={switchToRichText}
            onInsertImage={readOnly ? undefined : (file) => void insertMarkdownImage(file)}
            autoFocusEmpty={noteIsEmpty}
          />
        ) : editor === null ? (
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
            {showLoading ? (
              <div
                className="grid h-full place-items-center text-muted-foreground"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center gap-2 text-[12.5px]">
                  <span className="size-4 animate-pulse rounded-full bg-muted" />
                  Loading note…
                </div>
              </div>
            ) : (
              <div className="h-full" aria-busy="true" />
            )}
          </div>
        ) : (
          <NoteEditorSession
            editor={editor}
            readOnly={readOnly}
            theme={resolvedTheme === "dark" ? "dark" : "light"}
            noteWidth={noteWidth}
            onNoteWidthChange={setNoteWidth}
            outlineOpen={outlineOpen}
            onOutlineClose={() => setOutlineOpen(false)}
            handleEditorChange={autosave.handleEditorChange}
            onSwitchToMarkdown={requestSwitchToMarkdown}
          />
        )}
        <ImageUploadDock uploads={uploads} onRetry={handleUploadRetry} />
      </PageSurface>
      <ConfirmDialog
        open={markdownConfirmOpen}
        onOpenChange={(open) => {
          if (!open) markdownSwitchRef.current = null;
          setMarkdownConfirmOpen(open);
        }}
        title="Switch to Markdown?"
        description={
          <>
            Markdown can't keep every kind of formatting. In this note, the
            following will be simplified:
            <ul className="mt-2 list-inside list-disc">
              {markdownLosses.map((loss) => (
                <li key={loss}>{loss}</li>
              ))}
            </ul>
            Your rich text version is kept stored; the simplified version is
            used only while the note is in Markdown mode.
          </>
        }
        confirmLabel="Switch to Markdown"
        destructive={false}
        onConfirm={confirmSwitchToMarkdown}
      />
      <BoardSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        board={board}
        labels={[]}
        onSaved={(saved) => {
          setBoard(saved);
          void refresh();
        }}
        onRequestDelete={() => {
          setSettingsOpen(false);
          setDeleteOpen(true);
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${board.name}?`}
        description="The note and all of its contents will be permanently deleted. This cannot be undone."
        confirmLabel="Delete note"
        onConfirm={deleteBoard}
      />
    </>
  );
}

function NoteLoadError({
  icon,
  title,
  message,
  actionLabel,
  onAction,
}: {
  icon: React.ReactNode;
  title: string;
  message: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="grid h-full place-items-center px-6">
      <div className="max-w-sm text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-destructive/10 text-destructive">
          {icon}
        </span>
        <h1 className="font-display mt-4 text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          {message}
        </p>
        <Button className="mt-5" onClick={onAction}>
          {actionLabel}
        </Button>
      </div>
    </div>
  );
}
