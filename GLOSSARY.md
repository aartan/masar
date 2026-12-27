# GLOSSARY.md

Canonical vocabulary for the Masar domain. Use these terms in code, docs, and
conversations; challenge anything that conflicts (see the `domain-modeling`
skill). Deliberately free of implementation details.

## Workspace hierarchy

- **Workspace** — the root container of all a user's work. The free local
  workspace (no account) and each premium account's workspace are separate.
- **Project** — a top-level grouping of related work (e.g. "Masar app").
- **Folder** — an optional nesting level inside a project. Can contain spaces
  and nested folders, no depth limit. Deleting a folder permanently deletes
  its nested folders and spaces, including their contents.
- **Space** — a unit of work inside a project or folder. One of three types:
  - **Kanban space** — task board with columns and task cards.
  - **Whiteboard** — free-form infinite canvas (Excalidraw).
  - **Note** — rich-text document (BlockNote), with a markdown mode.
- **Board** — the database entity behind all three space types; a space is a
  board with a `type`. "Board" and "space" are used interchangeably in code.

## Kanban / tasks

- **Column** — a vertical lane on a Kanban space (e.g. To do, Doing, Done).
  Columns can be marked as **done** columns.
- **Task** — a single unit of work with title, description, status (column),
  priority, effort size, due date, labels, images, subtasks, and comments.
- **Task identifier** — the short public code (`MAS-K7F291`) used to reference,
  search for, and discuss a task. Unique within the workspace, derived from the
  task's internal id, and never reused after deletion.
- **Subtask** — a checklist item inside a task.
- **Comment** — a discussion entry on a task.
- **Label** — a tag applied to tasks across a board; `task_label` rows are the
  relationships between tasks and labels.
- **Dependency** — a finish-to-start relationship between two tasks: the
  dependent task may only begin once the dependency task is completed.
  `task_dependency` rows are the relationships. A task with at least one
  incomplete dependency is **blocked**; blocked state is derived and
  informational, it never prevents edits.

## Sync domain

- **Local workspace** — the always-available SQLite database (`masar.db` /
  `data/app.db`) used while signed out.
- **Mirror** — a premium account's local synced copy of the cloud workspace,
  one database per account (`sync/<user-id>.db`).
- **Outbox** — the queue (`sync_changes`) of local mutations awaiting push to
  the cloud, fed automatically by database triggers.
- **Push** — sending outbox changes to the sync API, idempotently.
- **Pull** — fetching remote changes after the local cursor and applying them.
- **Cursor** — the revision up to which the mirror has applied remote changes.
- **Revision** — a monotonic number the sync API assigns to each accepted
  change; defines pull ordering and the causal base for conflict resolution.
- **Conflict** — two devices changed the same entity without seeing each
  other's change. Resolved as **cloud** or **local** (keep one side's version).
- **Tombstone** — a deletion recorded as a change (`deleted: true`) so removal
  propagates rather than resurrecting on next sync.
- **Bootstrap** — first sync of a mirror: queue every existing entity so no
  local work is lost.
- **Restore** — replacing the cloud (or local) workspace with a validated
  backup; the server retains a pre-restore **recovery snapshot**.
- **Import local workspace** — the explicit, one-way action that copies the
  local workspace into a premium mirror. Signing in never uploads by itself.
