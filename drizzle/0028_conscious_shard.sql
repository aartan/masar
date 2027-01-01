ALTER TABLE `comments` ADD `edited` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Existing comments migrate as unedited. Recreate the outbox triggers so the
-- explicit marker is captured in sync payloads and survives push/pull.
DROP TRIGGER IF EXISTS `sync_comments_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_comments_update`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_comments_delete`;--> statement-breakpoint
CREATE TRIGGER `sync_comments_insert` AFTER INSERT ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', new.`id`, 0, json_object('id', new.`id`, 'task_id', new.`task_id`, 'whiteboard_id', new.`whiteboard_id`, 'note_id', new.`note_id`, 'author', new.`author`, 'author_id', new.`author_id`, 'parent_id', new.`parent_id`, 'body', new.`body`, 'deleted', new.`deleted`, 'edited', new.`edited`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER `sync_comments_update` AFTER UPDATE ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', new.`id`, 0, json_object('id', new.`id`, 'task_id', new.`task_id`, 'whiteboard_id', new.`whiteboard_id`, 'note_id', new.`note_id`, 'author', new.`author`, 'author_id', new.`author_id`, 'parent_id', new.`parent_id`, 'body', new.`body`, 'deleted', new.`deleted`, 'edited', new.`edited`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER `sync_comments_delete` AFTER DELETE ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', old.`id`, 1, json_object('id', old.`id`, 'task_id', old.`task_id`, 'whiteboard_id', old.`whiteboard_id`, 'note_id', old.`note_id`, 'author', old.`author`, 'author_id', old.`author_id`, 'parent_id', old.`parent_id`, 'body', old.`body`, 'deleted', old.`deleted`, 'edited', old.`edited`, 'created_at', old.`created_at`, 'updated_at', coalesce(old.`updated_at`, old.`created_at`)), unixepoch() * 1000);
END;
