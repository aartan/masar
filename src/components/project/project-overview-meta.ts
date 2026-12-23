import { FileText, LayoutGrid, PenLine, type LucideIcon } from "lucide-react";

import type { BoardType } from "@/lib/constants";
import type { FolderTreeNode } from "@/lib/folder-tree";

/**
 * Presentation metadata and pure folder-tree helpers for the project
 * overview. Kept in a module separate from the components so fast refresh
 * treats `project-overview-parts.tsx` as a components-only file.
 */

export const SPACE_TYPE_META: Record<BoardType, { icon: LucideIcon; label: string; tone: string }> =
  {
    kanban: {
      icon: LayoutGrid,
      label: "Kanban",
      tone: "bg-[var(--label-sage-bg)] text-[var(--label-sage-fg)]",
    },
    whiteboard: {
      icon: PenLine,
      label: "Whiteboard",
      tone: "bg-[var(--label-sky-bg)] text-[var(--label-sky-fg)]",
    },
    note: {
      icon: FileText,
      label: "Note",
      tone: "bg-[var(--label-amber-bg)] text-[var(--label-amber-fg)]",
    },
  };

export const FOLDER_TONE = "bg-[var(--label-slate-bg)] text-[var(--label-slate-fg)]";

export const PROJECT_TONE =
  "bg-primary/10 text-primary dark:bg-[var(--label-sage-bg)] dark:text-[var(--label-sage-fg)]";

export function spaceMeta(type: BoardType) {
  return SPACE_TYPE_META[type] ?? SPACE_TYPE_META.kanban;
}

export function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function countFolderSpaces(node: FolderTreeNode): number {
  return (
    node.boards.length + node.folders.reduce((total, child) => total + countFolderSpaces(child), 0)
  );
}

export function countFolderDescendants(node: FolderTreeNode): number {
  return node.folders.reduce((total, child) => total + 1 + countFolderDescendants(child), 0);
}

export function collectFolderIds(nodes: FolderTreeNode[]): string[] {
  return nodes.flatMap((node) => [node.folder.id, ...collectFolderIds(node.folders)]);
}
