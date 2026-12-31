"use client";

import * as React from "react";
import { UserRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/client-api";
import type { TaskAssignee } from "@/lib/types";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import { cn } from "@/lib/utils";

export const FORMER_COLLABORATOR_TOOLTIP =
  "This user is no longer a collaborator on this project. The task remains assigned for historical and auditing purposes.";
export const DELETED_USER_TOOLTIP =
  "This user account has been deleted. This task retains its original assignment for historical and auditing purposes.";

const UNASSIGNED = "__unassigned__";

interface AssigneeCandidate {
  userId: string;
  name: string;
  role: "owner" | "editor" | "viewer";
}

interface AssigneeDirectory {
  shared: boolean;
  currentUserId: string | null;
  canAssign: boolean;
  candidates: AssigneeCandidate[];
  identities?: Array<{
    userId: string;
    name: string | null;
    status: "active" | "former" | "deleted";
  }>;
}

function warningFor(assignee: TaskAssignee, completed: boolean): string | null {
  if (completed) return null;
  if (assignee.status === "former") return FORMER_COLLABORATOR_TOOLTIP;
  if (assignee.status === "deleted") return DELETED_USER_TOOLTIP;
  return null;
}

/**
 * Assignee name plus the amber historical warning. The warning is derived
 * from live membership status and completion, never stored on the task.
 */
export function AssigneeLabel({
  assignee,
  completed,
  className,
}: {
  assignee: TaskAssignee | null;
  completed: boolean;
  className?: string;
}) {
  if (!assignee) {
    return <span className={cn("text-[12px] text-muted-foreground", className)}>Unassigned</span>;
  }
  const warning = warningFor(assignee, completed);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate text-[12px] text-foreground">{assignee.name}</span>
      {warning && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge
              variant="outline"
              className="h-5 shrink-0 border-warning/25 bg-warning/10 px-1.5 text-[10px] text-warning"
              title={warning}
              aria-label={`Former collaborator. ${warning}`}
            >
              Former collaborator
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{warning}</TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}

/**
 * Task-detail assignment control. Owners/editors pick from active members;
 * viewers and archived tasks see the same label read-only. Former and deleted
 * assignees are intentionally not selectable, even when they are displayed.
 */
export function TaskAssigneeField({
  projectId,
  assignee,
  completed,
  readOnly,
  onAssign,
}: {
  projectId: string | null;
  assignee: TaskAssignee | null;
  completed: boolean;
  readOnly: boolean;
  onAssign: (assigneeId: string | null) => Promise<unknown> | void;
}) {
  const [directory, setDirectory] = React.useState<AssigneeDirectory | null>(null);

  const loadDirectory = React.useCallback(() => {
    if (!projectId) return;
    let cancelled = false;
    api<AssigneeDirectory>(`/api/projects/${projectId}/assignees`)
      .then((next) => {
        if (!cancelled) setDirectory(next);
      })
      .catch(() => {
        // Keep the read-only label when the directory is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  React.useEffect(() => loadDirectory(), [loadDirectory]);
  useOnSyncComplete(loadDirectory);

  React.useEffect(() => {
    if (!projectId) return;
    const onMembershipChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (!detail?.projectId || detail.projectId === projectId) loadDirectory();
    };
    window.addEventListener("masar:assignees-changed", onMembershipChanged);
    return () => window.removeEventListener("masar:assignees-changed", onMembershipChanged);
  }, [loadDirectory, projectId]);

  const editable = Boolean(projectId && directory?.shared && directory.canAssign && !readOnly);
  const identity = assignee
    ? directory?.identities?.find((item) => item.userId === assignee.id)
    : undefined;
  // Membership is dynamic: a directory refresh can turn an active assignee
  // into a former one (or back after rejoining) without reloading the sheet.
  const displayedAssignee =
    assignee && identity
      ? {
          id: assignee.id,
          name: identity.status === "deleted" ? "Deleted user" : (identity.name ?? assignee.name),
          status: identity.status,
        }
      : assignee;

  if (!editable || !directory) {
    return <AssigneeLabel assignee={displayedAssignee} completed={completed} />;
  }

  return (
    <Select
      value={displayedAssignee?.id ?? UNASSIGNED}
      onValueChange={(value) => void onAssign(value === UNASSIGNED ? null : value)}
    >
      <SelectTrigger className="h-8 min-w-0 text-[12.5px]">
        <span className="min-w-0 flex-1 text-left">
          <AssigneeLabel assignee={displayedAssignee} completed={completed} />
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
        {directory.candidates.map((candidate) => (
          <SelectItem key={candidate.userId} value={candidate.userId}>
            {candidate.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
