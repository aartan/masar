"use client";

import * as React from "react";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { LabelSettingsSection } from "@/components/board/label-settings-section";
import { useWorkspace } from "@/components/layout/workspace-provider";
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
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PrioritySelect } from "@/components/shared/priority-select";
import { SaveIndicator } from "@/components/shared/save-indicator";
import { SizeSelect } from "@/components/shared/size-select";
import { LabelChip } from "@/components/shared/task-meta";
import { api, errorMessage } from "@/lib/client-api";
import { folderPathLabel } from "@/lib/folder-tree";
import {
  defaultTaskDraftValues,
  restoreTaskDraftValues,
  serializeTaskDraftPayload,
  taskCreatePayloadFromDraft,
  taskDraftHasContent,
  type TaskDraftFormValues,
} from "@/lib/task-draft";
import { TaskDraftSaveLoop, type TaskDraftStatus } from "@/lib/task-draft-save-loop";
import type { BoardColumn, BoardSummary, Label as BoardLabel, Task, TaskDraft } from "@/lib/types";
import { cn } from "@/lib/utils";

const TASK_DRAFT_SAVE_DEBOUNCE_MS = 500;

interface NewTaskFormHandle {
  flushBeforeClose(): Promise<void>;
}

interface NewTaskFormProps {
  boardId: string;
  columns: BoardColumn[];
  labels: BoardLabel[];
  defaultColumnId?: string;
  onCreated: (task: Task) => void;
  onRequestClose: () => void;
  onCloseNow: () => void;
}

export function NewTaskDialog({
  open,
  onOpenChange,
  boardId,
  columns,
  labels,
  defaultColumnId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boardId: string;
  columns: BoardColumn[];
  labels: BoardLabel[];
  defaultColumnId?: string;
  onCreated: (task: Task) => void;
}) {
  const formRef = React.useRef<NewTaskFormHandle | null>(null);
  const closingRef = React.useRef(false);

  const closeNow = React.useCallback(() => {
    closingRef.current = false;
    onOpenChange(false);
  }, [onOpenChange]);

  const requestClose = React.useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const finish = () => {
      closingRef.current = false;
      onOpenChange(false);
    };
    const form = formRef.current;
    if (!form) {
      finish();
      return;
    }
    void form.flushBeforeClose().then(finish, finish);
  }, [onOpenChange]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else requestClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <NewTaskForm
          ref={formRef}
          boardId={boardId}
          columns={columns}
          labels={labels}
          defaultColumnId={defaultColumnId}
          onCreated={onCreated}
          onRequestClose={requestClose}
          onCloseNow={closeNow}
        />
      </DialogContent>
    </Dialog>
  );
}

const NewTaskForm = React.forwardRef<NewTaskFormHandle, NewTaskFormProps>(function NewTaskForm(
  { boardId, columns, labels, defaultColumnId, onCreated, onRequestClose, onCloseNow },
  ref,
) {
  const [values, setValues] = React.useState<TaskDraftFormValues>(() =>
    defaultTaskDraftValues(columns, defaultColumnId),
  );
  const [hydrated, setHydrated] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = React.useState(0);
  const [status, setStatus] = React.useState<TaskDraftStatus>({ phase: "idle" });
  const [lastSavedAt, setLastSavedAt] = React.useState<number | null>(null);
  const [hasSavedDraft, setHasSavedDraft] = React.useState(false);
  const [publishing, setPublishing] = React.useState(false);
  const [discarding, setDiscarding] = React.useState(false);
  const busy = publishing || discarding;

  const busyRef = React.useRef(false);
  const hydratedRef = React.useRef(false);
  const titleInputRef = React.useRef<HTMLInputElement | null>(null);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const loopRef = React.useRef<TaskDraftSaveLoop | null>(null);
  const valuesRef = React.useRef(values);
  const columnsRef = React.useRef(columns);
  const labelsRef = React.useRef(labels);
  const defaultColumnIdRef = React.useRef(defaultColumnId);

  React.useEffect(() => {
    valuesRef.current = values;
  }, [values]);

  React.useEffect(() => {
    columnsRef.current = columns;
    labelsRef.current = labels;
    defaultColumnIdRef.current = defaultColumnId;
  });

  React.useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const clearDebounce = React.useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  const computeSnapshot = React.useCallback(
    (candidate: TaskDraftFormValues) =>
      serializeTaskDraftPayload(
        candidate,
        columnsRef.current,
        labelsRef.current,
        defaultColumnIdRef.current,
      ),
    [],
  );

  React.useEffect(() => {
    const loop = new TaskDraftSaveLoop({
      boardId,
      save: async (targetBoardId, snapshot) => {
        if (snapshot === null) {
          await api(`/api/boards/${targetBoardId}/task-draft`, { method: "DELETE" });
        } else {
          await api(`/api/boards/${targetBoardId}/task-draft`, {
            method: "PUT",
            body: snapshot,
          });
        }
      },
      onStatus: (next) => {
        setStatus(next);
        if (next.phase === "saved") {
          setLastSavedAt(next.at);
          const current = loopRef.current;
          if (current) setHasSavedDraft(current.lastSavedSnapshot !== null);
        }
      },
    });
    loopRef.current = loop;

    const handleOnline = () => {
      if (loop.hasPendingSnapshot) loop.flush();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
      clearDebounce();
      // Flush on unmount without emitting status; disposed loops still finish
      // an already-started drain, so queued edits are not lost on navigation.
      loop.flush();
      loop.dispose();
      if (loopRef.current === loop) loopRef.current = null;
    };
  }, [boardId, clearDebounce]);

  React.useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const initial = defaultTaskDraftValues(columnsRef.current, defaultColumnIdRef.current);
    valuesRef.current = initial;
    setValues(initial);
    hydratedRef.current = false;
    setHydrated(false);
    setLoadError(null);
    setStatus({ phase: "idle" });
    setLastSavedAt(null);
    setHasSavedDraft(false);
    clearDebounce();
    loopRef.current?.setSavedSnapshot(null);

    async function loadDraft() {
      try {
        const result = await api<{ draft: TaskDraft | null }>(`/api/boards/${boardId}/task-draft`, {
          signal: controller.signal,
        });
        if (cancelled) return;
        const currentColumns = columnsRef.current;
        const currentLabels = labelsRef.current;
        const currentDefaultColumnId = defaultColumnIdRef.current;
        const loop = loopRef.current;
        if (result.draft) {
          const restored = restoreTaskDraftValues(
            result.draft,
            currentColumns,
            currentLabels,
            currentDefaultColumnId,
          );
          valuesRef.current = restored;
          setValues(restored);
          loop?.setSavedSnapshot(
            serializeTaskDraftPayload(
              restored,
              currentColumns,
              currentLabels,
              currentDefaultColumnId,
            ),
          );
          setHasSavedDraft(true);
          const parsedAt = Date.parse(result.draft.updatedAt);
          const savedAt = Number.isFinite(parsedAt) ? parsedAt : Date.now();
          setStatus({ phase: "saved", at: savedAt });
          setLastSavedAt(savedAt);
        } else {
          loop?.setSavedSnapshot(null);
        }
        hydratedRef.current = true;
        setHydrated(true);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof Error && error.name === "AbortError") return;
        setLoadError(errorMessage(error));
      }
    }
    void loadDraft();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [boardId, loadAttempt, clearDebounce]);

  React.useEffect(() => {
    if (hydrated) titleInputRef.current?.focus();
  }, [hydrated]);

  function queueDraft(nextValues: TaskDraftFormValues) {
    const loop = loopRef.current;
    if (!loop || !hydratedRef.current) return;
    loop.change(computeSnapshot(nextValues));
    clearDebounce();
    if (!loop.hasPendingSnapshot) return;
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      const current = loopRef.current;
      if (!current) return;
      // Re-normalize against the latest columns/labels so a label deleted
      // while the dialog was open cannot make the save fail validation.
      current.change(computeSnapshot(valuesRef.current));
      if (current.hasPendingSnapshot) current.flush();
    }, TASK_DRAFT_SAVE_DEBOUNCE_MS);
  }

  function patchValues(patch: Partial<TaskDraftFormValues>) {
    const next = { ...valuesRef.current, ...patch };
    valuesRef.current = next;
    setValues(next);
    queueDraft(next);
  }

  const flushDraftNow = React.useCallback(() => {
    clearDebounce();
    const loop = loopRef.current;
    if (!loop || !hydratedRef.current) return;
    loop.change(computeSnapshot(valuesRef.current));
    if (loop.hasPendingSnapshot) loop.flush();
  }, [clearDebounce, computeSnapshot]);

  React.useImperativeHandle(
    ref,
    () => ({
      async flushBeforeClose() {
        clearDebounce();
        const loop = loopRef.current;
        if (!loop) return;
        if (hydratedRef.current) loop.change(computeSnapshot(valuesRef.current));
        if (loop.hasPendingSnapshot) loop.flush();
        await loop.flushAndWait();
      },
    }),
    [clearDebounce, computeSnapshot],
  );

  const effectiveColumnId = columns.some((column) => column.id === values.columnId)
    ? values.columnId
    : (columns.find((column) => column.id === defaultColumnId)?.id ?? columns[0]?.id ?? "");
  const inputsDisabled = !hydrated || busy;
  const showDiscard = hydrated && (hasSavedDraft || taskDraftHasContent(values));

  function toggleLabel(id: string) {
    const current = valuesRef.current.labelIds;
    patchValues({
      labelIds: current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    });
  }

  function handleBlur(event: React.FocusEvent<HTMLFormElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    flushDraftNow();
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current || !hydratedRef.current) return;
    const payload = taskCreatePayloadFromDraft(
      valuesRef.current,
      columnsRef.current,
      labelsRef.current,
      defaultColumnIdRef.current,
    );
    if (!payload) return;

    busyRef.current = true;
    setPublishing(true);
    clearDebounce();
    const loop = loopRef.current;
    try {
      await loop?.pause();
      const { task } = await api<{ task: Task }>(`/api/boards/${boardId}/task-draft/publish`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      loop?.dispose();
      onCreated(task);
      toast.success("Task created", {
        description: "It has been added to the space.",
      });
      onCloseNow();
    } catch (error) {
      loop?.resume();
      if (loop && hydratedRef.current) queueDraft(valuesRef.current);
      toast.error("Could not create task", {
        description: errorMessage(error),
      });
      setPublishing(false);
      busyRef.current = false;
    }
  }

  async function handleDiscard() {
    if (busyRef.current || !hydratedRef.current) return;
    busyRef.current = true;
    setDiscarding(true);
    clearDebounce();
    const loop = loopRef.current;
    try {
      await loop?.pause();
      await api(`/api/boards/${boardId}/task-draft`, { method: "DELETE" });
      loop?.setSavedSnapshot(null);
      loop?.resume();
      const defaults = defaultTaskDraftValues(columnsRef.current, defaultColumnIdRef.current);
      valuesRef.current = defaults;
      setValues(defaults);
      setHasSavedDraft(false);
      setStatus({ phase: "idle" });
      setLastSavedAt(null);
      setDiscarding(false);
      busyRef.current = false;
      titleInputRef.current?.focus();
    } catch (error) {
      loop?.resume();
      if (loop && hydratedRef.current) queueDraft(valuesRef.current);
      toast.error("Could not discard draft", {
        description: errorMessage(error),
      });
      setDiscarding(false);
      busyRef.current = false;
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>New task</DialogTitle>
        <DialogDescription>
          Capture the work now. Drafts save automatically on this device.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={handleSubmit} onBlur={handleBlur} className="space-y-4">
        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-[12px] text-warning"
          >
            <span>Could not load the saved draft. {loadError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLoadAttempt((count) => count + 1)}
            >
              Retry
            </Button>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="new-task-title">Title</Label>
          <Input
            ref={titleInputRef}
            id="new-task-title"
            value={values.title}
            onChange={(event) => patchValues({ title: event.target.value })}
            placeholder="What needs to be done?"
            maxLength={200}
            required
            disabled={inputsDisabled}
            autoFocus
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="new-task-description">
            Description <span className="font-normal text-muted-foreground">optional</span>
          </Label>
          <Textarea
            id="new-task-description"
            value={values.description}
            onChange={(event) => patchValues({ description: event.target.value })}
            placeholder="Add context, links, or acceptance criteria…"
            rows={3}
            maxLength={5000}
            disabled={inputsDisabled}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Column</Label>
            <Select
              value={effectiveColumnId}
              onValueChange={(columnId) => patchValues({ columnId })}
              disabled={inputsDisabled}
            >
              <SelectTrigger>
                <SelectValue placeholder="Choose a column" />
              </SelectTrigger>
              <SelectContent>
                {columns.map((column) => (
                  <SelectItem key={column.id} value={column.id}>
                    {column.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Priority</Label>
            <PrioritySelect
              value={values.priority}
              onChange={(priority) => patchValues({ priority })}
              disabled={inputsDisabled}
              className="h-9"
            />
          </div>
          <div className="space-y-2">
            <Label>Effort</Label>
            <SizeSelect
              value={values.complexity}
              onChange={(complexity) => patchValues({ complexity })}
              disabled={inputsDisabled}
              className="h-9"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-task-due">Due date</Label>
            <Input
              id="new-task-due"
              type="date"
              value={values.dueDate}
              onChange={(event) => patchValues({ dueDate: event.target.value })}
              disabled={inputsDisabled}
            />
          </div>
        </div>
        {labels.length > 0 && (
          <div className="space-y-2">
            <Label>Labels</Label>
            <div className="flex flex-wrap gap-1.5">
              {labels.map((label) => {
                const selected = values.labelIds.includes(label.id);
                return (
                  <button
                    key={label.id}
                    type="button"
                    onClick={() => toggleLabel(label.id)}
                    disabled={inputsDisabled}
                    className={cn(
                      "inline-flex items-center rounded-full border p-0.5 transition-all disabled:cursor-not-allowed disabled:opacity-50",
                      selected
                        ? "border-primary/50 bg-primary/8"
                        : "border-transparent opacity-90 hover:opacity-100",
                    )}
                    aria-pressed={selected}
                  >
                    <LabelChip label={label} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <DialogFooter className="sm:items-center">
          <div className="flex flex-wrap items-center gap-2 sm:mr-auto">
            {showDiscard && (
              <Button
                type="button"
                variant="outline"
                className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void handleDiscard()}
                disabled={busy}
              >
                {discarding && <Loader2 className="size-4 animate-spin" />}
                Discard draft
              </Button>
            )}
            {!hydrated && !loadError ? (
              <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                Loading draft…
              </span>
            ) : (
              <SaveIndicator status={status} onRetry={flushDraftNow} lastSavedAt={lastSavedAt} />
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" onClick={onRequestClose} disabled={busy}>
              Close
            </Button>
            <Button
              type="submit"
              disabled={inputsDisabled || !values.title.trim() || !effectiveColumnId}
            >
              {publishing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Create task
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  );
});

export function ColumnFormDialog({
  open,
  onOpenChange,
  boardId,
  column,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boardId: string;
  column?: BoardColumn | null;
  onSaved: (column: BoardColumn) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <ColumnForm
          key={column?.id ?? "new"}
          boardId={boardId}
          column={column}
          onSaved={onSaved}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ColumnForm({
  boardId,
  column,
  onSaved,
  onClose,
}: {
  boardId: string;
  column?: BoardColumn | null;
  onSaved: (column: BoardColumn) => void;
  onClose: () => void;
}) {
  const editing = Boolean(column);
  const [name, setName] = React.useState(column?.name ?? "");
  const [isDone, setIsDone] = React.useState(column?.isDone ?? false);
  const [loading, setLoading] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || loading) return;
    setLoading(true);
    try {
      const endpoint = editing ? `/api/columns/${column?.id}` : `/api/boards/${boardId}/columns`;
      const { column: saved } = await api<{ column: BoardColumn }>(endpoint, {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(editing ? { name: name.trim() } : { name: name.trim(), isDone }),
      });
      onSaved(saved);
      onClose();
      toast.success(editing ? "Column renamed" : "Column created");
    } catch (error) {
      toast.error(editing ? "Could not rename column" : "Could not create column", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? "Rename column" : "Add a column"}</DialogTitle>
        <DialogDescription>
          {editing
            ? "Give this stage of your workflow a clearer name."
            : "Shape the space around the way your work actually moves."}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="column-name">Name</Label>
          <Input
            id="column-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Ready to ship"
            maxLength={60}
            required
            disabled={loading}
            autoFocus
          />
        </div>
        {!editing && (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
            <Checkbox
              checked={isDone}
              onCheckedChange={(checked) => setIsDone(checked === true)}
              disabled={loading}
              className="mt-0.5"
            />
            <span>
              <span className="block text-[12.5px] font-medium">Completion column</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                Tasks moved here count as completed. Only one column can be the completion column.
              </span>
            </span>
          </label>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || loading}>
            {loading && <Loader2 className="size-4 animate-spin" />}
            {editing ? "Save name" : "Add column"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function BoardSettingsDialog({
  open,
  onOpenChange,
  board,
  labels,
  onSaved,
  onLabelCreated,
  onLabelUpdated,
  onLabelDeleted,
  onRequestDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  board: BoardSummary;
  labels: BoardLabel[];
  onSaved: (board: BoardSummary) => void;
  onLabelCreated?: (label: BoardLabel) => void;
  onLabelUpdated?: (label: BoardLabel) => void;
  onLabelDeleted?: (labelId: string) => void;
  onRequestDelete: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <BoardSettingsForm
          board={board}
          labels={labels}
          onSaved={onSaved}
          onLabelCreated={onLabelCreated}
          onLabelUpdated={onLabelUpdated}
          onLabelDeleted={onLabelDeleted}
          onClose={() => onOpenChange(false)}
          onRequestDelete={onRequestDelete}
        />
      </DialogContent>
    </Dialog>
  );
}

function BoardSettingsForm({
  board,
  labels,
  onSaved,
  onLabelCreated,
  onLabelUpdated,
  onLabelDeleted,
  onClose,
  onRequestDelete,
}: {
  board: BoardSummary;
  labels: BoardLabel[];
  onSaved: (board: BoardSummary) => void;
  onLabelCreated?: (label: BoardLabel) => void;
  onLabelUpdated?: (label: BoardLabel) => void;
  onLabelDeleted?: (labelId: string) => void;
  onClose: () => void;
  onRequestDelete: () => void;
}) {
  const { projects, folders } = useWorkspace();
  const [name, setName] = React.useState(board.name);
  const [description, setDescription] = React.useState(board.description ?? "");
  const [projectId, setProjectId] = React.useState(board.projectId ?? "");
  const [folderId, setFolderId] = React.useState<string | null>(board.folderId);
  const [loading, setLoading] = React.useState(false);
  const activeProjects = projects.filter((project) => !project.archived);
  const projectFolders = folders
    .filter((folder) => folder.projectId === projectId)
    .map((folder) => ({
      folder,
      label: folderPathLabel(folders, folder.id),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  function handleProjectChange(value: string) {
    setProjectId(value);
    setFolderId(null);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || loading) return;
    setLoading(true);
    try {
      const { board: saved } = await api<{ board: BoardSummary }>(`/api/boards/${board.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          ...(projectId ? { projectId } : {}),
          folderId,
        }),
      });
      onSaved(saved);
      onClose();
      toast.success("Space updated");
    } catch (error) {
      toast.error("Could not update space", {
        description: errorMessage(error),
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Space settings</DialogTitle>
        <DialogDescription>
          {board.type === "whiteboard"
            ? "Rename the canvas, update its description, or move it to another project."
            : board.type === "note"
              ? "Rename the note, update its description, or move it to another project."
              : "Rename your space, update its description, move it between projects or folders, and manage its labels."}
        </DialogDescription>
      </DialogHeader>
      <form id="board-settings-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="board-settings-name">Name</Label>
          <Input
            id="board-settings-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            required
            disabled={loading}
            autoFocus
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Type</Label>
            <div className="flex h-9 items-center rounded-lg border border-input bg-muted/30 px-3 text-[13px] capitalize text-muted-foreground">
              {board.type}
            </div>
          </div>
          <div className="space-y-2">
            <Label>Project</Label>
            <Select
              value={projectId}
              onValueChange={handleProjectChange}
              disabled={loading || activeProjects.length === 0}
            >
              <SelectTrigger>
                <SelectValue placeholder="Project" />
              </SelectTrigger>
              <SelectContent>
                {activeProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {projectFolders.length > 0 && (
          <div className="space-y-2">
            <Label>Folder</Label>
            <Select
              value={folderId ?? "__root__"}
              onValueChange={(value) => setFolderId(value === "__root__" ? null : value)}
              disabled={loading}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__root__">Project root</SelectItem>
                {projectFolders.map(({ folder, label }) => (
                  <SelectItem key={folder.id} value={folder.id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="board-settings-description">Description</Label>
          <Textarea
            id="board-settings-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={400}
            rows={3}
            disabled={loading}
          />
        </div>
      </form>
      {board.type === "kanban" && (
        <LabelSettingsSection
          boardId={board.id}
          labels={labels}
          onCreated={onLabelCreated!}
          onUpdated={onLabelUpdated ?? (() => undefined)}
          onDeleted={onLabelDeleted ?? (() => undefined)}
        />
      )}
      <DialogFooter className="border-t border-border/60 pt-4">
        <Button
          type="button"
          variant="outline"
          className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onRequestDelete}
        >
          Delete space…
        </Button>
        <Button type="button" variant="outline" onClick={onClose} disabled={loading}>
          Cancel
        </Button>
        <Button type="submit" form="board-settings-form" disabled={!name.trim() || loading}>
          {loading && <Loader2 className="size-4 animate-spin" />}
          Save changes
        </Button>
      </DialogFooter>
    </>
  );
}
