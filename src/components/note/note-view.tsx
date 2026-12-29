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
import { CommentsPanel } from "@/components/shared/comments-panel";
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
import { hasFileDrag, insertDroppedNoteImages, isNoteEditorTarget } from "@/lib/note-image-drop";
import {
  noteBlocksToMarkdown,
  noteMarkdownImageLine,
  noteMarkdownLossLabels,
  parseNoteMarkdownSafe,
} from "@/lib/note-markdown";
import { registerEmbeddedNoteImages, retryEmbeddedNoteImages } from "@/lib/note-image-retry";
import { useDelayedLoading } from "@/lib/use-delayed-loading";
import { useNoteAutosave } from "@/lib/use-note-autosave";
import { useNoteDocument } from "@/lib/use-note-document";
import { useNoteImages, uploadNoteImage } from "@/lib/use-note-images";
import { useNoteSync } from "@/lib/use-note-sync";
import { useNoteWidth } from "@/lib/use-note-width";
import { useOnline } from "@/lib/use-online";
import type { ImageUploadItem } from "@/lib/use-image-uploads";
import type { BoardSummary, NoteFormat } from "@/lib/types";
import type { ReadOnlyReason } from "@/lib/viewer-readonly";

export function NoteView({
  board: initialBoard,
  readOnly: readOnlyProp,
  readOnlyReason: readOnlyReasonProp = null,
  canComment,
  targetCommentId = null,
}: {
  board: BoardSummary;
  /** Viewer/unknown-permission gating resolved by the board page. */
  readOnly?: boolean;
  /** Why the note is read-only (archived vs viewer vs revoked); drives copy. */
  readOnlyReason?: ReadOnlyReason;
  canComment?: boolean;
  /**
   * A notification comment target: opens the comments panel on arrival so
   * the panel can scroll to and highlight the exact comment.
   */
  targetCommentId?: string | null;
}) {
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { projects, refresh, imageStorage } = useWorkspace();
  const [board, setBoard] = React.useState(initialBoard);
  const [prevInitialBoard, setPrevInitialBoard] = React.useState(initialBoard);
  if (prevInitialBoard !== initialBoard) {
    setPrevInitialBoard(initialBoard);
    setBoard(initialBoard);
  }
  const archived = projects.find((project) => project.id === board.projectId)?.archived ?? false;
  const readOnly = readOnlyProp ?? archived;
  // The board page always passes the reason; standalone callers fall back to
  // the previous archived wording.
  const readOnlyReason: Exclude<ReadOnlyReason, null> = readOnlyReasonProp ?? "archived";

  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [noteWidth, setNoteWidth] = useNoteWidth();
  // Comments and outline are mutually exclusive side panels. A single state
  // keeps them from ever stacking over each other: opening one closes the
  // other (the comments drawer renders after the editor in DOM order and
  // would otherwise sit on top of the outline at the same z-index).
  // A deep-link target opens the comments panel on arrival — including a
  // fresh mount from elsewhere in the application.
  const [panel, setPanel] = React.useState<"none" | "outline" | "comments">(
    targetCommentId ? "comments" : "none",
  );
  const outlineOpen = panel === "outline";
  const commentsOpen = panel === "comments";
  const closeOutline = React.useCallback(
    () => setPanel((current) => (current === "outline" ? "none" : current)),
    [],
  );
  const toggleOutline = React.useCallback(
    () => setPanel((current) => (current === "outline" ? "none" : "outline")),
    [],
  );
  const toggleComments = React.useCallback(
    () => setPanel((current) => (current === "comments" ? "none" : "comments")),
    [],
  );
  const closeComments = React.useCallback(
    () => setPanel((current) => (current === "comments" ? "none" : current)),
    [],
  );

  // Notification click-through: arriving with a comment target opens the
  // comments panel so its content can scroll to the comment. Prop-to-state
  // sync happens during render (the target only changes when the URL does),
  // so a manual close stays closed until a new target arrives.
  const [prevTargetCommentId, setPrevTargetCommentId] = React.useState(targetCommentId);
  if (prevTargetCommentId !== targetCommentId) {
    setPrevTargetCommentId(targetCommentId);
    if (targetCommentId) setPanel("comments");
  }
  const online = useOnline();

  const [editor, setEditor] = React.useState<BlockNoteEditor | null>(null);
  const editorRef = React.useRef<BlockNoteEditor | null>(null);
  const pageRef = React.useRef<HTMLDivElement | null>(null);
  /** True while the loaded content started empty (brand-new note). */
  const [noteIsEmpty, setNoteIsEmpty] = React.useState(false);

  const [format, setFormat] = React.useState<NoteFormat>("rich");
  const [markdownSource, setMarkdownSource] = React.useState("");
  const markdownSurfaceRef = React.useRef<NoteMarkdownSurfaceHandle | null>(null);
  /** Files behind markdown upload dock items, kept for retries. */
  const markdownUploadFilesRef = React.useRef(new Map<string, File>());
  const markdownUploadSequenceRef = React.useRef(0);
  /** A rich document to mount the editor from instead of the persisted one. */
  const richOverrideRef = React.useRef<{
    document: string;
    updatedAt: string | null;
  } | null>(null);
  /** The export prepared for a pending rich -> markdown switch. */
  const markdownSwitchRef = React.useRef<string | null>(null);
  const [markdownLosses, setMarkdownLosses] = React.useState<string[]>([]);
  const [markdownConfirmOpen, setMarkdownConfirmOpen] = React.useState(false);

  const document = useNoteDocument(board.id);
  const autosave = useNoteAutosave({ boardId: board.id, readOnly });
  const { uploadFile, uploads } = useNoteImages(board.id, editorRef, {
    imageStorageAvailable: imageStorage,
  });

  const applyRemoteMarkdown = React.useCallback(
    (source: string) => {
      editorRef.current = null;
      setEditor(null);
      closeOutline();
      setMarkdownSource(source);
      setNoteIsEmpty(source === "");
      setFormat("markdown");
    },
    [closeOutline],
  );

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

  const showLoading = useDelayedLoading(editor === null && document.state.status === "loading");

  // BoardPage mounts NoteView with `key={boardId}`, so the board id never
  // changes while this component is mounted: no stale instance or in-flight
  // response from a previous board can ever reach this note.

  /**
   * Adopt the loaded content once per board: markdown notes hand their raw
   * source to the surface (and continue any interrupted save), rich notes
   * wait for the editor creation effect below.
   */
  const [adoptedBoardId, setAdoptedBoardId] = React.useState<string | null>(null);
  if (
    document.state.status === "ready" &&
    document.state.boardId === board.id &&
    adoptedBoardId !== board.id
  ) {
    setAdoptedBoardId(board.id);
    if (document.state.format === "markdown") {
      const source = document.state.adoptedPending?.content ?? document.state.markdown ?? "";
      setMarkdownSource(source);
      setNoteIsEmpty(source === "");
      setFormat("markdown");
    } else {
      setFormat("rich");
    }
  }

  /** Registers the adopted content with the autosave loop, once per board. */
  const autosaveAppliedRef = React.useRef(false);
  React.useEffect(() => {
    if (autosaveAppliedRef.current) return;
    if (adoptedBoardId !== board.id) return;
    if (document.state.status !== "ready" || document.state.boardId !== board.id) return;
    if (document.state.format !== "markdown") return;
    autosaveAppliedRef.current = true;
    const source = document.state.adoptedPending?.content ?? document.state.markdown ?? "";
    autosave.setSavedMarkdown(source, document.state.updatedAt);
    if (document.state.adoptedPending) {
      autosave.adoptAndFlush("markdown", document.state.adoptedPending.content);
    } else {
      autosave.markSaved();
    }
  }, [adoptedBoardId, board.id, document.state, autosave]);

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

  const insertMarkdownImage = React.useCallback(
    async (file: File, existingId?: string) => {
      const targetBoardId = board.id;
      const id = existingId ?? `markdown-${Date.now()}-${++markdownUploadSequenceRef.current}`;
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

        // The surface ref is null once this note unmounts, so the line can
        // never be inserted into a different note's surface.
        markdownSurfaceRef.current?.insertTextAtCaret(noteMarkdownImageLine(file.name, url));
      } catch (error) {
        uploads.finish(id, "failed", {
          message: errorMessage(error),
          retryable: Boolean(imageStorage),
        });
        // The file stays registered so the dock can retry the upload.
      }
    },
    [board.id, imageStorage, uploads],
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
   * jump its scroll position. BlockNoteView can mount the editor view more
   * than once while the page settles (a remount drops focus), so the title is
   * focused again on every mount until the note has content.
   */
  React.useEffect(() => {
    if (!editor || readOnly || !noteIsEmpty) return;
    const focusTitle = () => {
      const element = editor.domElement;
      if (!element?.isConnected) return;
      // A click may have focused and positioned the editor while the DOM
      // was mounting; never override that user intent.
      const active = window.document.activeElement;
      if (active && element.contains(active)) return;
      const firstBlock = editor.document[0];
      if (firstBlock) editor.setTextCursorPosition(firstBlock, "end");
      editor.focus();
    };
    focusTitle();
    return editor.onMount(focusTitle);
  }, [editor, readOnly, noteIsEmpty]);

  // Cmd/Ctrl+S flushes (or retries) the pending save instead of opening the
  // browser's save dialog.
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
      initialContent: empty ? [{ type: "heading", props: { level: 1 } }] : initialBlocks,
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
      container.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((input) => {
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

  // The rich document in storage is left untouched by a switch to markdown.
  const switchToMarkdown = React.useCallback(
    (source: string) => {
      autosave.switchFormat("markdown", source);
      editorRef.current = null;
      setEditor(null);
      closeOutline();
      setMarkdownSource(source);
      setNoteIsEmpty(source === "");
      setFormat("markdown");
    },
    [autosave, closeOutline],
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

  // When parsing fails the switch is refused and the source stays intact, so a
  // note never ends up empty.
  const switchToRichText = React.useCallback(() => {
    const blocks = parseNoteMarkdownSafe(markdownSource);
    if (blocks === null) {
      toast.error("Could not switch back to rich text", {
        description: "The Markdown source could not be read. It was left unchanged.",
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
          readOnlyReason={readOnlyReason}
          status={autosave.status}
          lastSavedAt={autosave.lastSavedAt}
          offline={!online}
          outlineOpen={outlineOpen}
          hideOutline={format === "markdown"}
          commentsOpen={commentsOpen}
          onToggleOutline={toggleOutline}
          onToggleComments={toggleComments}
          onRetry={autosave.retry}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div className="relative flex min-h-0 flex-1 flex-col">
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
              onOutlineClose={closeOutline}
              handleEditorChange={autosave.handleEditorChange}
              onSwitchToMarkdown={requestSwitchToMarkdown}
            />
          )}
          <CommentsPanel
            boardId={board.id}
            open={commentsOpen}
            readOnly={readOnly}
            canComment={canComment ?? !archived}
            onClose={closeComments}
            targetCommentId={targetCommentId}
          />
        </div>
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
            Markdown can't keep every kind of formatting. In this note, the following will be
            simplified:
            <ul className="mt-2 list-inside list-disc">
              {markdownLosses.map((loss) => (
                <li key={loss}>{loss}</li>
              ))}
            </ul>
            Your rich text version is kept stored; the simplified version is used only while the
            note is in Markdown mode.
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
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{message}</p>
        <Button className="mt-5" onClick={onAction}>
          {actionLabel}
        </Button>
      </div>
    </div>
  );
}
