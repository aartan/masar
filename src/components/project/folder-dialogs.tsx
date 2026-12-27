"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, errorMessage } from "@/lib/client-api";
import { folderPathLabel, folderSubtreeIds } from "@/lib/folder-tree";
import type { BoardSummary, FolderSummary } from "@/lib/types";

const ROOT_VALUE = "__root__";

export function CreateFolderDialog({
  open,
  onOpenChange,
  projectId,
  parentId,
  parentName,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  parentId: string | null;
  /** Display name of the parent folder, used in the dialog copy. */
  parentName?: string;
  onDone?: () => void;
}) {
  const [name, setName] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) setName("");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || loading) return;
    setLoading(true);
    try {
      await api("/api/folders", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          parentId,
          name: name.trim(),
        }),
      });
      onOpenChange(false);
      onDone?.();
      toast.success("Folder created");
    } catch (error) {
      toast.error("Could not create folder", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New folder</DialogTitle>
          <DialogDescription>
            {parentId && parentName
              ? `Create a folder inside ${parentName}. Folders can hold spaces and more folders.`
              : "Group spaces inside this project. You can add subfolders later."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="new-folder-name">Folder name</Label>
            <Input
              id="new-folder-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Marketing"
              maxLength={80}
              required
              disabled={loading}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || loading}>
              {loading && <Loader2 className="size-4 animate-spin" />}
              Create folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FolderSettingsDialog({
  folder,
  folders,
  open,
  onOpenChange,
  onDone,
}: {
  folder: FolderSummary | null;
  folders: FolderSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}) {
  const [name, setName] = React.useState("");
  const [destination, setDestination] = React.useState(ROOT_VALUE);
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open && folder) {
      setName(folder.name);
      setDestination(folder.parentId ?? ROOT_VALUE);
    }
  }

  const destinations = React.useMemo(() => {
    if (!folder) return [];
    const blocked = folderSubtreeIds(folders, folder.id);
    return folders
      .filter((item) => item.projectId === folder.projectId && !blocked.has(item.id))
      .map((item) => ({ item, label: folderPathLabel(folders, item.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [folder, folders]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!folder || !name.trim() || loading) return;
    setLoading(true);
    try {
      if (name.trim() !== folder.name) {
        await api(`/api/folders/${folder.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name: name.trim() }),
        });
      }
      const parentId = destination === ROOT_VALUE ? null : destination;
      if (parentId !== folder.parentId) {
        await api(`/api/folders/${folder.id}/move`, {
          method: "POST",
          body: JSON.stringify({ parentId, index: 100000 }),
        });
      }
      onOpenChange(false);
      onDone?.();
      toast.success("Folder updated");
    } catch (error) {
      toast.error("Could not update folder", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Folder settings</DialogTitle>
          <DialogDescription>
            Rename this folder or move it, with everything inside, to another location in the
            project.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="folder-settings-name">Name</Label>
            <Input
              id="folder-settings-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
              disabled={loading}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="folder-settings-location">Location</Label>
            <Select value={destination} onValueChange={setDestination} disabled={loading}>
              <SelectTrigger id="folder-settings-location">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ROOT_VALUE}>Project root</SelectItem>
                {destinations.map(({ item, label }) => (
                  <SelectItem key={item.id} value={item.id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || loading}>
              {loading && <Loader2 className="size-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveFolderDialog({
  folder,
  folders,
  open,
  onOpenChange,
  onMoved,
}: {
  folder: FolderSummary | null;
  folders: FolderSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved?: (destination: { projectId: string; folderId: string | null }) => void;
}) {
  const [destination, setDestination] = React.useState(ROOT_VALUE);
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open && folder) {
      setDestination(folder.parentId ?? ROOT_VALUE);
      setLoading(false);
    }
  }

  const destinations = React.useMemo(() => {
    if (!folder) return [];
    const blocked = folderSubtreeIds(folders, folder.id);
    return folders
      .filter((item) => item.projectId === folder.projectId && !blocked.has(item.id))
      .map((item) => ({ item, label: folderPathLabel(folders, item.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [folder, folders]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!folder || loading) return;
    const parentId = destination === ROOT_VALUE ? null : destination;
    if (parentId === folder.parentId) {
      onOpenChange(false);
      return;
    }
    setLoading(true);
    try {
      await api(`/api/folders/${folder.id}/move`, {
        method: "POST",
        body: JSON.stringify({ parentId, index: 100000 }),
      });
      toast.success("Folder moved");
      onOpenChange(false);
      onMoved?.({ projectId: folder.projectId, folderId: parentId });
    } catch (error) {
      toast.error("Could not move folder", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move folder</DialogTitle>
          <DialogDescription>
            Choose a new location for <strong>{folder?.name}</strong>. Spaces and subfolders inside
            it move with it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="move-folder-location">Location</Label>
            <Select value={destination} onValueChange={setDestination} disabled={loading}>
              <SelectTrigger id="move-folder-location" autoFocus>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ROOT_VALUE}>Project root</SelectItem>
                {destinations.map(({ item, label }) => (
                  <SelectItem key={item.id} value={item.id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 className="size-4 animate-spin" />}
              Move folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteFolderDialog({
  folder,
  folders,
  boards,
  open,
  onOpenChange,
  onDeleted,
}: {
  folder: FolderSummary | null;
  folders: FolderSummary[];
  boards: BoardSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (folder: FolderSummary) => void;
}) {
  const [loading, setLoading] = React.useState(false);
  const subtreeIds = folder ? folderSubtreeIds(folders, folder.id) : new Set<string>();
  const containedBoards = folder
    ? boards.filter((board) => board.folderId !== null && subtreeIds.has(board.folderId))
    : [];
  const subfolderCount = Math.max(0, subtreeIds.size - 1);
  const spaceCount = containedBoards.length;
  const kanbanCount = containedBoards.filter((board) => board.type === "kanban").length;
  const whiteboardCount = containedBoards.filter((board) => board.type === "whiteboard").length;
  const noteCount = containedBoards.filter((board) => board.type === "note").length;
  const taskCount = containedBoards.reduce((total, board) => total + board.taskCount, 0);
  const spaceBreakdown = [
    ...(kanbanCount > 0 ? [`${kanbanCount} Kanban`] : []),
    ...(whiteboardCount > 0 ? [`${whiteboardCount} Whiteboard`] : []),
    ...(noteCount > 0 ? [`${noteCount} Note`] : []),
  ].join(", ");
  const summaryParts = [
    ...(subfolderCount > 0
      ? [`${subfolderCount} subfolder${subfolderCount === 1 ? "" : "s"}`]
      : []),
    ...(spaceCount > 0
      ? [
          `${spaceCount} space${spaceCount === 1 ? "" : "s"}${spaceBreakdown ? ` (${spaceBreakdown})` : ""}`,
        ]
      : []),
    ...(taskCount > 0 ? [`${taskCount} task${taskCount === 1 ? "" : "s"}`] : []),
  ];
  const contentSummary =
    summaryParts.length > 1
      ? `${summaryParts.slice(0, -1).join(", ")} and ${summaryParts[summaryParts.length - 1]}`
      : (summaryParts[0] ?? "");
  const isEmpty = summaryParts.length === 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!folder || loading) return;
    setLoading(true);
    try {
      await api(`/api/folders/${folder.id}`, { method: "DELETE" });
      onOpenChange(false);
      onDeleted?.(folder);
      toast.success("Folder deleted", {
        description: `${folder.name} and its contents were permanently deleted.`,
      });
    } catch (error) {
      toast.error("Could not delete folder", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete folder</DialogTitle>
          <DialogDescription>
            This permanently deletes <strong>{folder?.name}</strong>.{" "}
            {isEmpty ? "This folder is empty." : `It contains ${contentSummary}.`} This cannot be
            undone.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={loading}
            >
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={loading}>
              {loading && <Loader2 className="size-4 animate-spin" />}
              Delete folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
