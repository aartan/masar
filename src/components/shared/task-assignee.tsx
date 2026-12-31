"use client";

import { UserRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ProjectAssignmentDirectory, TaskAssignee } from "@/lib/types";
import { cn } from "@/lib/utils";

export const FORMER_COLLABORATOR_TOOLTIP =
  "This user is no longer a collaborator on this project. The task remains assigned for historical and auditing purposes.";
export const DELETED_USER_TOOLTIP =
  "This user account has been deleted. This task retains its original assignment for historical and auditing purposes.";

const UNASSIGNED = "__unassigned__";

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
 * Controlled task-detail assignment field. All directory data arrives with the
 * task detail, so mounting the field never starts a network request.
 */
export function TaskAssigneeField({
  directory,
  assignee,
  completed,
  readOnly,
  onAssign,
}: {
  directory: ProjectAssignmentDirectory;
  assignee: TaskAssignee | null;
  completed: boolean;
  readOnly: boolean;
  onAssign: (assigneeId: string | null) => Promise<unknown> | void;
}) {
  const editable = Boolean(directory.shared && directory.canAssign && !readOnly);
  const identity = assignee
    ? directory.identities.find((item) => item.userId === assignee.id)
    : undefined;
  // Membership is dynamic: a directory refresh can turn an active assignee
  // into a former one (or back after rejoining) without reloading the sheet.
  const displayedAssignee =
    assignee && identity
      ? {
          id: assignee.id,
          name: identity.status === "deleted" ? "Deleted user" : (identity.name ?? assignee.name),
          status: identity.status,
          imageUrl: identity.status === "deleted" ? null : identity.imageUrl,
        }
      : assignee;

  if (!editable) {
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
