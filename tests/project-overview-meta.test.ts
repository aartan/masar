import { describe, expect, it } from "vitest";

import {
  SPACE_TYPE_META,
  collectFolderIds,
  countFolderDescendants,
  countFolderSpaces,
  plural,
  spaceMeta,
} from "@/components/project/project-overview-meta";
import type { FolderTreeNode } from "@/lib/folder-tree";
import type { BoardSummary, FolderSummary } from "@/lib/types";

function folder(id: string, overrides: Partial<FolderSummary> = {}): FolderSummary {
  return {
    id,
    projectId: "project-1",
    name: `Folder ${id}`,
    parentId: null,
    position: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function board(id: string): BoardSummary {
  return {
    id,
    projectId: "project-1",
    folderId: null,
    type: "kanban",
    name: `Board ${id}`,
    description: null,
    rememberViewport: false,
    position: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    taskCount: 0,
    doneCount: 0,
    columnCount: 0,
  };
}

function node(
  id: string,
  folders: FolderTreeNode[] = [],
  boards: BoardSummary[] = [],
): FolderTreeNode {
  return { folder: folder(id), folders, boards };
}

describe("spaceMeta", () => {
  it("resolves every board type", () => {
    expect(spaceMeta("kanban").label).toBe("Kanban");
    expect(spaceMeta("whiteboard").label).toBe("Whiteboard");
    expect(spaceMeta("note").label).toBe("Note");
  });

  it("falls back to kanban metadata", () => {
    expect(spaceMeta("unknown" as never)).toEqual(SPACE_TYPE_META.kanban);
  });
});

describe("plural", () => {
  it("pluralises words", () => {
    expect(plural(1, "column")).toBe("1 column");
    expect(plural(3, "column")).toBe("3 columns");
  });
});

describe("folder tree counts", () => {
  const tree = node(
    "root",
    [node("child", [node("grandchild")], [board("b1"), board("b2")])],
    [board("b3")],
  );

  it("counts spaces recursively", () => {
    expect(countFolderSpaces(tree)).toBe(3);
  });

  it("counts descendant folders recursively", () => {
    expect(countFolderDescendants(tree)).toBe(2);
    expect(countFolderDescendants(node("leaf"))).toBe(0);
  });
});

describe("collectFolderIds", () => {
  it("collects ids depth-first", () => {
    const tree = [node("a", [node("b")]), node("c")];
    expect(collectFolderIds(tree)).toEqual(["a", "b", "c"]);
  });

  it("returns an empty list for an empty hierarchy", () => {
    expect(collectFolderIds([])).toEqual([]);
  });
});
