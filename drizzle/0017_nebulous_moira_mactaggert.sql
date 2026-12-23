ALTER TABLE `boards` ADD `remember_viewport` integer DEFAULT false NOT NULL;--> statement-breakpoint
--
-- Recreate the board snapshot triggers so the remember-viewport setting
-- synchronises (older clients ignore the extra key).
--
DROP TRIGGER IF EXISTS `sync_boards_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_boards_update`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_boards_delete`;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_boards_insert` AFTER INSERT ON `boards`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('board', new.`id`, 0, json_object('id', new.`id`, 'owner_id', new.`owner_id`, 'project_id', new.`project_id`, 'folder_id', new.`folder_id`, 'type', new.`type`, 'name', new.`name`, 'description', new.`description`, 'remember_viewport', new.`remember_viewport`, 'position', new.`position`, 'created_at', new.`created_at`, 'updated_at', new.`updated_at`), coalesce(new.`updated_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_boards_update` AFTER UPDATE ON `boards`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('board', new.`id`, 0, json_object('id', new.`id`, 'owner_id', new.`owner_id`, 'project_id', new.`project_id`, 'folder_id', new.`folder_id`, 'type', new.`type`, 'name', new.`name`, 'description', new.`description`, 'remember_viewport', new.`remember_viewport`, 'position', new.`position`, 'created_at', new.`created_at`, 'updated_at', new.`updated_at`), coalesce(new.`updated_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_boards_delete` AFTER DELETE ON `boards`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('board', old.`id`, 1, json_object('id', old.`id`, 'owner_id', old.`owner_id`, 'project_id', old.`project_id`, 'folder_id', old.`folder_id`, 'type', old.`type`, 'name', old.`name`, 'description', old.`description`, 'remember_viewport', old.`remember_viewport`, 'position', old.`position`, 'created_at', old.`created_at`, 'updated_at', old.`updated_at`), unixepoch() * 1000);
END;
