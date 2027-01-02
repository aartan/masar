"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LabelSettingsSection } from "@/components/board/label-settings-section";
import { api, errorMessage } from "@/lib/client-api";
import { createProjectLabel } from "@/lib/labels";
import type { Label as BoardLabel, ProjectSummary } from "@/lib/types";

export function RenameProjectDialog({
  project,
  projectLabels,
  open,
  onOpenChange,
  onDone,
}: {
  project: ProjectSummary | null;
  projectLabels: BoardLabel[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}) {
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [labels, setLabels] = React.useState<BoardLabel[]>([]);
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open && project) {
      setName(project.name);
      setDescription(project.description ?? "");
      setLabels(projectLabels);
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!project || !name.trim() || loading) return;
    setLoading(true);
    try {
      await api(`/api/projects/${project.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
        }),
      });
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast.error("Could not update project", { description: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Project settings</DialogTitle>
          <DialogDescription>
            Give this project a clear name and a short description.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="project-name">Name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
              disabled={loading}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-description">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </Label>
            <Textarea
              id="project-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={400}
              rows={3}
              placeholder="What is this project about?"
              disabled={loading}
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
              Save
            </Button>
          </DialogFooter>
        </form>
        {project && (
          <LabelSettingsSection
            labels={labels}
            onCreate={(draft) => createProjectLabel(project.id, draft)}
            onCreated={(label) =>
              setLabels((current) =>
                current.some((item) => item.id === label.id) ? current : [...current, label],
              )
            }
            onUpdated={(updated) =>
              setLabels((current) =>
                current.map((label) => (label.id === updated.id ? updated : label)),
              )
            }
            onDeleted={(labelId) =>
              setLabels((current) => current.filter((label) => label.id !== labelId))
            }
            allowImportFromGlobal
            createHint="These labels are shared across every Kanban space in this project. Import a global label to create an independent project copy."
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}) {
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setName("");
      setDescription("");
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || loading) return;
    setLoading(true);
    try {
      await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
        }),
      });
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast.error("Could not create project", { description: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a project</DialogTitle>
          <DialogDescription>
            Projects group related boards. You can add boards to it next.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="new-project-name">Name</Label>
            <Input
              id="new-project-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Client work"
              maxLength={80}
              required
              disabled={loading}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-project-description">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </Label>
            <Textarea
              id="new-project-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What is this project about?"
              maxLength={400}
              rows={3}
              disabled={loading}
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
              Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  open,
  onOpenChange,
  onDeleted,
}: {
  project: ProjectSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const [confirmation, setConfirmation] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) setConfirmation("");
  }

  const boardCount = project?.boardCount ?? 0;
  const kanbanCount = project?.kanbanCount ?? 0;
  const whiteboardCount = project?.whiteboardCount ?? 0;
  const noteCount = project?.noteCount ?? 0;
  const taskCount = project?.taskCount ?? 0;
  const spaceBreakdown = [
    ...(kanbanCount > 0 ? [`${kanbanCount} Kanban`] : []),
    ...(whiteboardCount > 0 ? [`${whiteboardCount} Whiteboard`] : []),
    ...(noteCount > 0 ? [`${noteCount} Note`] : []),
  ].join(", ");
  const summaryParts = [
    ...(boardCount > 0
      ? [
          `${boardCount} space${boardCount === 1 ? "" : "s"}${spaceBreakdown ? ` (${spaceBreakdown})` : ""}`,
        ]
      : []),
    ...(taskCount > 0 ? [`${taskCount} task${taskCount === 1 ? "" : "s"}`] : []),
  ];
  const contentSummary =
    summaryParts.length > 1
      ? `${summaryParts.slice(0, -1).join(", ")} and ${summaryParts[summaryParts.length - 1]}`
      : (summaryParts[0] ?? "");
  const isEmpty = summaryParts.length === 0;
  const expected = project?.name ?? "";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!project || confirmation.trim() !== expected || loading) return;
    setLoading(true);
    try {
      await api(`/api/projects/${project.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmation }),
      });
      onOpenChange(false);
      onDeleted?.();
      toast.success("Project deleted", {
        description: `${project.name} and its spaces were permanently removed.`,
      });
    } catch (error) {
      toast.error("Could not delete project", { description: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete project</DialogTitle>
          <DialogDescription>
            This permanently deletes <strong>{project?.name}</strong>.{" "}
            {isEmpty ? "This project is empty." : `It contains ${contentSummary}.`} This cannot be
            undone.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="delete-confirmation">
              Type <span className="font-semibold">{expected}</span> to confirm
            </Label>
            <Input
              id="delete-confirmation"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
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
            <Button
              type="submit"
              variant="destructive"
              disabled={confirmation.trim() !== expected || loading}
            >
              {loading && <Loader2 className="size-4 animate-spin" />}
              Delete project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
