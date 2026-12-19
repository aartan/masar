import type { BlockNoteEditor } from "@blocknote/core";

export interface NoteDropPoint {
  clientX: number;
  clientY: number;
}

export interface NoteDropAnchor {
  blockId: string;
  placement: "before" | "after";
}

export interface NoteDropBlock {
  blockId: string;
  top: number;
  bottom: number;
}

export function hasFileDrag(dataTransfer: DataTransfer | null): boolean {
  return Boolean(
    dataTransfer && Array.from(dataTransfer.types).includes("Files"),
  );
}

/**
 * BlockNote binds its file-drop handler to the editable `.bn-editor` element.
 * The surrounding note margins belong to ancestors, so those drops never reach
 * it. Detect them here and leave in-editor drops to BlockNote.
 */
export function isNoteEditorTarget(
  editor: BlockNoteEditor,
  target: EventTarget | null,
): boolean {
  const editorElement = editor.domElement;
  return Boolean(
    editorElement && target instanceof Node && editorElement.contains(target),
  );
}

export function pickNoteDropAnchor(
  blocks: NoteDropBlock[],
  clientY: number,
): NoteDropAnchor | null {
  const first = blocks[0];
  if (!first) return null;
  if (clientY <= first.top) {
    return { blockId: first.blockId, placement: "before" };
  }

  const last = blocks[blocks.length - 1]!;
  if (clientY >= last.bottom) {
    return { blockId: last.blockId, placement: "after" };
  }

  for (const block of blocks) {
    if (clientY < block.top) {
      return { blockId: block.blockId, placement: "before" };
    }
    if (clientY <= block.bottom) {
      const middle = (block.top + block.bottom) / 2;
      return {
        blockId: block.blockId,
        placement: clientY < middle ? "before" : "after",
      };
    }
  }

  return { blockId: last.blockId, placement: "after" };
}

function findNoteDropAnchor(
  editor: BlockNoteEditor,
  point: NoteDropPoint,
): NoteDropAnchor | null {
  const editorElement = editor.domElement;
  const blocks: NoteDropBlock[] = [];

  if (editorElement) {
    const elements = editorElement.querySelectorAll<HTMLElement>(
      ":scope > .bn-block-group > .bn-block-outer[data-id]",
    );
    for (const element of elements) {
      const blockId = element.getAttribute("data-id");
      if (!blockId || !editor.getBlock(blockId)) continue;
      const rect = element.getBoundingClientRect();
      blocks.push({ blockId, top: rect.top, bottom: rect.bottom });
    }
  }

  const anchor = pickNoteDropAnchor(blocks, point.clientY);
  if (anchor) return anchor;

  // The editor has not mounted its DOM yet: append to the document instead.
  const lastBlock = editor.document[editor.document.length - 1];
  return lastBlock ? { blockId: lastBlock.id, placement: "after" } : null;
}

function uploadedImageUrl(result: string | Record<string, unknown>): string {
  if (typeof result === "string") return result;
  const url = (result as { props?: { url?: unknown } }).props?.url;
  if (typeof url === "string") return url;
  throw new Error("The image upload returned no URL.");
}

/**
 * Inserts empty image blocks first so the drop gets immediate loading
 * feedback, then uploads. Insertion failures are left to the caller.
 */
export async function insertDroppedNoteImages({
  editor,
  files,
  point,
}: {
  editor: BlockNoteEditor;
  files: File[];
  point: NoteDropPoint;
}): Promise<void> {
  if (files.length === 0) return;

  let anchor = findNoteDropAnchor(editor, point);
  if (!anchor) return;

  const placements: Array<{ file: File; blockId: string }> = [];
  try {
    for (const file of files) {
      if (!editor.getBlock(anchor.blockId)) {
        const lastBlock = editor.document[editor.document.length - 1];
        if (!lastBlock) break;
        anchor = { blockId: lastBlock.id, placement: "after" };
      }

      const [inserted] = editor.insertBlocks(
        [{ type: "image", props: { url: "" } }],
        anchor.blockId,
        anchor.placement,
      );
      if (!inserted) {
        throw new Error("BlockNote did not insert the image block");
      }
      placements.push({ file, blockId: inserted.id });
      anchor = { blockId: inserted.id, placement: "after" };
    }
  } catch (error) {
    for (const placement of placements) {
      if (editor.getBlock(placement.blockId)) {
        editor.removeBlocks([placement.blockId]);
      }
    }
    throw error;
  }

  const upload = editor.uploadFile;
  if (!upload) {
    for (const placement of placements) {
      if (editor.getBlock(placement.blockId)) {
        editor.removeBlocks([placement.blockId]);
      }
    }
    throw new Error("Image uploads are not available in this editor.");
  }

  await Promise.all(
    placements.map(async ({ file, blockId }) => {
      try {
        const result = await upload(file, blockId);
        const url = uploadedImageUrl(result);
        if (editor.getBlock(blockId)) {
          editor.updateBlock(blockId, { props: { url } });
        }
      } catch {
        // uploadFile already reports validation and storage failures and
        // schedules removal of the placeholder block. Remove it here too if
        // that did not happen (for example the editor changed underneath).
        if (editor.getBlock(blockId)) {
          editor.removeBlocks([blockId]);
        }
      }
    }),
  );
}
