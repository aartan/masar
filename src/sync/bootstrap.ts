import type { Transaction } from "@libsql/client";

/**
 * First-sync bootstrap: queue every existing entity into the outbox so no
 * local work is lost when a mirror connects to the cloud for the first time.
 */

export async function bootstrapChanges(tx: Transaction): Promise<void> {
  const statements = [
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'project', id, 0,
       json_object('id', id, 'owner_id', owner_id, 'name', name, 'description', description,
                   'position', position, 'archived', archived, 'archived_at', archived_at,
                   'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from projects
     order by position, created_at`,
    // Parent folders must be pushed before their children. The recursive CTE
    // orders the tree by path; the fallback catches orphaned/corrupt rows so no
    // folder is silently omitted from a bootstrap.
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     with recursive tree(id, path) as (
       select id, printf('%012d/%s', position, id) from folders where parent_id is null
       union all
       select f.id, tree.path || '/' || printf('%012d/%s', f.position, f.id)
       from folders f join tree on f.parent_id = tree.id
     )
     select 'folder', f.id, 0,
       json_object('id', f.id, 'owner_id', f.owner_id, 'project_id', f.project_id,
                   'parent_id', f.parent_id, 'name', f.name, 'position', f.position,
                   'created_at', f.created_at, 'updated_at', f.updated_at),
       coalesce(f.updated_at, unixepoch() * 1000)
     from tree join folders f on f.id = tree.id
     order by tree.path`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'folder', id, 0,
       json_object('id', id, 'owner_id', owner_id, 'project_id', project_id,
                   'parent_id', parent_id, 'name', name, 'position', position,
                   'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from folders
     where id not in (select entity_id from sync_changes where entity_type = 'folder')`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'board', id, 0,
       json_object('id', id, 'owner_id', owner_id, 'project_id', project_id,
                   'folder_id', folder_id, 'type', type,
                   'name', name, 'description', description,
                   'remember_viewport', remember_viewport,
                   'position', position, 'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from boards
     order by position, created_at`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'column', id, 0,
       json_object('id', id, 'board_id', board_id, 'name', name, 'position', position,
                   'is_done', is_done, 'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from columns
     order by board_id, position`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'label', id, 0,
       json_object('id', id, 'board_id', board_id, 'project_id', project_id,
                   'name', name, 'color', color,
                   'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
       coalesce(updated_at, created_at, unixepoch() * 1000)
     from labels
     order by project_id, board_id, name`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'task', id, 0,
       json_object('id', id, 'code', code, 'board_id', board_id, 'column_id', column_id, 'title', title,
                   'description', description, 'priority', priority, 'complexity', complexity,
                   'due_date', due_date, 'assignee', assignee, 'assignee_id', assignee_id,
                   'owner_id', owner_id, 'position', position,
                   'completed_at', completed_at, 'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from tasks
     order by board_id, column_id, position`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'task_label', task_id || ':' || label_id, 0,
       json_object('task_id', task_id, 'label_id', label_id),
       unixepoch() * 1000
     from task_labels`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'task_dependency', task_id || ':' || depends_on_task_id, 0,
       json_object('task_id', task_id, 'depends_on_task_id', depends_on_task_id),
       unixepoch() * 1000
     from task_dependencies`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'subtask', id, 0,
       json_object('id', id, 'task_id', task_id, 'title', title, 'completed', completed,
                   'position', position, 'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
       coalesce(updated_at, created_at, unixepoch() * 1000)
     from subtasks
     order by task_id, position`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'comment', id, 0,
       json_object('id', id, 'task_id', task_id, 'whiteboard_id', whiteboard_id, 'note_id', note_id,
                   'author', author, 'author_id', author_id, 'parent_id', parent_id,
                   'body', body, 'deleted', deleted, 'edited', edited,
                   'created_at', created_at, 'updated_at', coalesce(updated_at, created_at)),
       coalesce(updated_at, created_at, unixepoch() * 1000)
     from comments
     order by task_id, created_at`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'whiteboard', board_id, 0,
       json_object('id', board_id, 'board_id', board_id, 'scene', scene, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from whiteboards`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'note', board_id, 0,
       json_object('id', board_id, 'board_id', board_id, 'document', document,
                   'format', format, 'markdown', markdown, 'updated_at', updated_at),
       coalesce(updated_at, unixepoch() * 1000)
     from notes`,
    `insert into sync_changes (entity_type, entity_id, deleted, data, updated_at)
     select 'task_image', id, 0,
       json_object('id', id, 'task_id', task_id, 'url', url, 'name', name,
                   'position', position, 'created_at', created_at, 'updated_at', updated_at),
       coalesce(updated_at, created_at, unixepoch() * 1000)
     from task_images
     order by task_id, position`,
  ];
  for (const sql of statements) await tx.execute(sql);
}
