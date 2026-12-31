"use client";

import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UserAvatar } from "@/components/shared/user-avatar";
import type { ProjectAssignmentDirectory, TaskAssignee } from "@/lib/types";
import { cn } from "@/lib/utils";

export const FORMER_COLLABORATOR_TOOLTIP =
  "This user is no longer a collaborator on this project. The task remains assigned for historical and auditing purposes.";
export const DELETED_USER_TOOLTIP =
  "This user account has been deleted. This task retains its original assignment for historical and auditing purposes.";
export const FORMER_OWNER_TOOLTIP =
  "This user is no longer a collaborator on this project. The task retains its historical owner for accountability and auditing purposes.";
export const DELETED_OWNER_TOOLTIP =
  "This user account has been deleted. The task retains its historical owner for accountability and auditing purposes.";

const NONE = "__none__";

interface PersonCopy {
  emptyLabel: string;
  noneOptionLabel: string;
  formerTooltip: string;
  deletedTooltip: string;
}

const ASSIGNEE_COPY: PersonCopy = {
  emptyLabel: "Unassigned",
  noneOptionLabel: "Unassigned",
  formerTooltip: FORMER_COLLABORATOR_TOOLTIP,
  deletedTooltip: DELETED_USER_TOOLTIP,
};

const OWNER_COPY: PersonCopy = {
  emptyLabel: "No owner",
  noneOptionLabel: "No owner",
  formerTooltip: FORMER_OWNER_TOOLTIP,
  deletedTooltip: DELETED_OWNER_TOOLTIP,
};

function warningFor(person: TaskAssignee, completed: boolean, copy: PersonCopy): string | null {
  if (completed) return null;
  if (person.status === "former") return copy.formerTooltip;
  if (person.status === "deleted") return copy.deletedTooltip;
  return null;
}

function PersonLabel({
  person,
  completed,
  copy,
  className,
}: {
  person: TaskAssignee | null;
  completed: boolean;
  copy: PersonCopy;
  className?: string;
}) {
  if (!person) {
    return (
      <span className={cn("text-[12px] text-muted-foreground", className)}>{copy.emptyLabel}</span>
    );
  }
  const warning = warningFor(person, completed, copy);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <UserAvatar
        name={person.name}
        imageUrl={person.imageUrl}
        deleted={person.status === "deleted"}
        userId={person.id}
        className="size-5 shrink-0"
      />
      <span className="truncate text-[12px] text-foreground">{person.name}</span>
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
  return (
    <PersonLabel
      person={assignee}
      completed={completed}
      copy={ASSIGNEE_COPY}
      className={className}
    />
  );
}

/** Owner name plus the same historical warnings used for assignees. */
export function OwnerLabel({
  owner,
  completed,
  className,
}: {
  owner: TaskAssignee | null;
  completed: boolean;
  className?: string;
}) {
  return (
    <PersonLabel person={owner} completed={completed} copy={OWNER_COPY} className={className} />
  );
}

/**
 * Shared controlled person field for task ownership and assignment. All
 * directory data arrives with the task detail, so mounting never starts a
 * network request.
 */
function TaskPersonField({
  directory,
  person,
  readOnly,
  copy,
  onAssign,
  renderLabel,
}: {
  directory: ProjectAssignmentDirectory;
  person: TaskAssignee | null;
  readOnly: boolean;
  copy: PersonCopy;
  onAssign: (userId: string | null) => Promise<unknown> | void;
  renderLabel: (person: TaskAssignee | null) => React.ReactNode;
}) {
  const editable = Boolean(directory.shared && directory.canAssign && !readOnly);
  const identity = person
    ? directory.identities.find((item) => item.userId === person.id)
    : undefined;
  // Membership is dynamic: a directory refresh can turn an active person into
  // a former one (or back after rejoining) without reloading the sheet.
  const displayedPerson =
    person && identity
      ? {
          id: person.id,
          name: identity.status === "deleted" ? "Deleted user" : (identity.name ?? person.name),
          status: identity.status,
          imageUrl: identity.status === "deleted" ? null : identity.imageUrl,
        }
      : person;

  if (!editable) {
    return renderLabel(displayedPerson);
  }

  return (
    <Select
      value={displayedPerson?.id ?? NONE}
      onValueChange={(value) => void onAssign(value === NONE ? null : value)}
    >
      <SelectTrigger className="h-8 min-w-0 text-[12.5px]">
        <span className="min-w-0 flex-1 text-left">{renderLabel(displayedPerson)}</span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{copy.noneOptionLabel}</SelectItem>
        {directory.candidates.map((candidate) => (
          <SelectItem key={candidate.userId} value={candidate.userId}>
            {candidate.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Controlled task-detail assignee field. */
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
  return (
    <TaskPersonField
      directory={directory}
      person={assignee}
      readOnly={readOnly}
      copy={ASSIGNEE_COPY}
      onAssign={onAssign}
      renderLabel={(person) => <AssigneeLabel assignee={person} completed={completed} />}
    />
  );
}

/** Controlled task-detail owner field. */
export function TaskOwnerField({
  directory,
  owner,
  completed,
  readOnly,
  onAssign,
}: {
  directory: ProjectAssignmentDirectory;
  owner: TaskAssignee | null;
  completed: boolean;
  readOnly: boolean;
  onAssign: (ownerId: string | null) => Promise<unknown> | void;
}) {
  return (
    <TaskPersonField
      directory={directory}
      person={owner}
      readOnly={readOnly}
      copy={OWNER_COPY}
      onAssign={onAssign}
      renderLabel={(person) => <OwnerLabel owner={person} completed={completed} />}
    />
  );
}
