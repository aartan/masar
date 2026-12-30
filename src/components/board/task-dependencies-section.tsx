"use client";

import * as React from "react";
import { Ban, Check, Loader2, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";

import { BlockedBadge } from "@/components/shared/task-meta";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, errorMessage } from "@/lib/client-api";
import type { TaskDependencyCandidate, TaskDependencyInfo, TaskDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

function DependencyRow({ info }: { info: TaskDependencyInfo }) {
  return (
    <>
      <span className="mt-0.5 shrink-0">
        {info.done ? (
          <Check className="size-3.5 text-success" aria-label="Completed" />
        ) : (
          <Ban className="size-3.5 text-warning" aria-label="Incomplete" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "truncate text-[12.5px] font-medium",
            info.done && "text-muted-foreground line-through",
          )}
        >
          {info.title}
        </p>
        <p className="truncate text-[10.5px] text-muted-foreground">
          {info.projectName ? `${info.projectName} › ` : ""}
          {info.boardName} · {info.columnName}
        </p>
      </div>
    </>
  );
}

export function TaskDependenciesSection({
  task,
  detail,
  readOnly = false,
  onDependenciesChange,
}: {
  task: TaskDetail;
  detail: TaskDetail;
  readOnly?: boolean;
  onDependenciesChange: (detail: TaskDetail) => void;
}) {
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<TaskDependencyCandidate[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [addingId, setAddingId] = React.useState<string | null>(null);
  const [removingId, setRemovingId] = React.useState<string | null>(null);
  const searchTokenRef = React.useRef(0);

  const taskId = task.id;
  const { dependencies, dependents } = detail;

  async function refresh() {
    const { task: fresh } = await api<{ task: TaskDetail }>(`/api/tasks/${taskId}`);
    onDependenciesChange(fresh);
  }

  async function addDependency(dependsOnTaskId: string) {
    setAddingId(dependsOnTaskId);
    try {
      await api(`/api/tasks/${taskId}/dependencies`, {
        method: "POST",
        body: JSON.stringify({ dependsOnTaskId }),
      });
      await refresh();
      setPickerOpen(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setAddingId(null);
    }
  }

  async function removeDependency(dependsOnTaskId: string) {
    setRemovingId(dependsOnTaskId);
    try {
      await api(`/api/tasks/${taskId}/dependencies/${dependsOnTaskId}`, {
        method: "DELETE",
      });
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRemovingId(null);
    }
  }

  async function searchCandidates(value: string) {
    setQuery(value);
    const token = ++searchTokenRef.current;
    if (!value.trim()) {
      setResults(null);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const { results: found } = await api<{ results: TaskDependencyCandidate[] }>(
        `/api/tasks/${taskId}/dependency-candidates?q=${encodeURIComponent(value)}`,
      );
      if (token !== searchTokenRef.current) return;
      setResults(found);
    } catch (error) {
      if (token !== searchTokenRef.current) return;
      setSearchError(errorMessage(error));
    } finally {
      if (token === searchTokenRef.current) setSearching(false);
    }
  }

  function openPicker() {
    setPickerOpen(true);
    setQuery("");
    setResults(null);
    setSearchError(null);
  }

  return (
    <>
      <section className="mt-6 border-t border-border/60 pt-5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            Dependencies
            {task.isBlocked && <BlockedBadge waitingOnCount={task.waitingOnCount} />}
          </h3>
          {!readOnly && (
            <Button
              variant="ghost"
              size="sm"
              onClick={openPicker}
              className="h-7 gap-1 px-2 text-[11.5px] text-muted-foreground"
            >
              <Plus className="size-3.5" />
              Add dependency
            </Button>
          )}
        </div>

        <div className="mt-2.5 space-y-3">
          <div>
            <h4 className="text-[11px] font-medium text-muted-foreground">Depends on</h4>
            {dependencies.length === 0 ? (
              <p className="mt-1 text-[11.5px] text-muted-foreground/80">
                This task can start immediately.
              </p>
            ) : (
              <ul className="mt-1.5 space-y-0.5">
                {dependencies.map((info) => (
                  <li
                    key={info.taskId}
                    className="group/dependency flex items-start gap-2.5 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/40"
                  >
                    <DependencyRow info={info} />
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => void removeDependency(info.taskId)}
                        disabled={removingId === info.taskId}
                        aria-label={`Remove dependency on ${info.title}`}
                        className="mt-0.5 shrink-0 text-muted-foreground/0 transition-colors group-hover/dependency:text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        {removingId === info.taskId ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <X className="size-3.5" />
                        )}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {dependents.length > 0 && (
            <div>
              <h4 className="text-[11px] font-medium text-muted-foreground">Blocked by</h4>
              <ul className="mt-1.5 space-y-0.5">
                {dependents.map((info) => (
                  <li
                    key={info.taskId}
                    className="flex items-start gap-2.5 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/40"
                  >
                    <DependencyRow info={info} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add dependency</DialogTitle>
            <DialogDescription>
              This task will show as blocked until the chosen task is completed.
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              onChange={(event) => void searchCandidates(event.target.value)}
              placeholder="Search tasks by title or ID…"
              aria-label="Search tasks to depend on"
              className="h-8 bg-card/60 pl-8 text-[12.5px]"
            />
          </div>
          <div className="scrollbar-thin max-h-72 min-h-16 overflow-y-auto">
            {searchError ? (
              <p className="px-1 py-2 text-[12px] text-destructive">{searchError}</p>
            ) : searching ? (
              <div className="flex items-center justify-center py-4" role="status" aria-busy="true">
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
                <span className="sr-only">Searching</span>
              </div>
            ) : results === null ? (
              <p className="px-1 py-2 text-[12px] text-muted-foreground">
                Type to search any task in your workspace.
              </p>
            ) : results.length === 0 ? (
              <p className="px-1 py-2 text-[12px] text-muted-foreground">No matching tasks.</p>
            ) : (
              <ul className="space-y-0.5 py-1">
                {results.map((candidate) => (
                  <li key={candidate.taskId}>
                    <button
                      type="button"
                      onClick={() => void addDependency(candidate.taskId)}
                      disabled={addingId !== null}
                      className="flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50 disabled:opacity-60"
                    >
                      <span className="mt-0.5 shrink-0">
                        {candidate.done ? (
                          <Check className="size-3.5 text-success" />
                        ) : (
                          <Ban className="size-3.5 text-muted-foreground/50" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium">
                          {candidate.title}
                        </span>
                        <span className="block truncate text-[10.5px] text-muted-foreground">
                          {candidate.projectName ? `${candidate.projectName} › ` : ""}
                          {candidate.boardName} · {candidate.columnName}
                        </span>
                      </span>
                      {addingId === candidate.taskId && (
                        <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
