import * as React from "react";

const STORAGE_PREFIX = "masar:project-collapsed-folders:";

function readCollapsed(projectId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + projectId);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id): id is string => typeof id === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

/**
 * Remembers which folders are collapsed on a project overview, per project.
 * Folders are expanded by default so new folders are always visible.
 */
export function useCollapsedFolders(projectId: string) {
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() =>
    readCollapsed(projectId),
  );

  React.useEffect(() => {
    try {
      const key = STORAGE_PREFIX + projectId;
      if (collapsed.size === 0) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify([...collapsed]));
    } catch {
      /* localStorage can be unavailable in restricted contexts. */
    }
  }, [collapsed, projectId]);

  const isCollapsed = React.useCallback(
    (folderId: string) => collapsed.has(folderId),
    [collapsed],
  );

  const toggle = React.useCallback((folderId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, []);

  const expandAll = React.useCallback(() => setCollapsed(new Set()), []);
  const collapseAll = React.useCallback(
    (folderIds: string[]) => setCollapsed(new Set(folderIds)),
    [],
  );

  return { isCollapsed, toggle, expandAll, collapseAll, collapsedCount: collapsed.size };
}
