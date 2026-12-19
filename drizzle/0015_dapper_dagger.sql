ALTER TABLE `notes` ADD `format` text DEFAULT 'rich' NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` ADD `markdown` text;--> statement-breakpoint
--
-- The note sync triggers carry the authoring format and the markdown source
-- alongside the rich document, so a synced note keeps its mode and raw
-- source. Recreate the 0009 triggers against the new columns.
--
DROP TRIGGER IF EXISTS `sync_notes_insert`;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_notes_insert` AFTER INSERT ON `notes`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('note', new.`board_id`, 0, json_object('id', new.`board_id`, 'board_id', new.`board_id`, 'document', new.`document`, 'format', new.`format`, 'markdown', new.`markdown`, 'updated_at', new.`updated_at`), coalesce(new.`updated_at`, unixepoch() * 1000));
END;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_notes_update`;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_notes_update` AFTER UPDATE ON `notes`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  DELETE FROM `sync_changes`
  WHERE `entity_type` = 'note' AND `entity_id` = new.`board_id` AND `deleted` = 0;
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('note', new.`board_id`, 0, json_object('id', new.`board_id`, 'board_id', new.`board_id`, 'document', new.`document`, 'format', new.`format`, 'markdown', new.`markdown`, 'updated_at', new.`updated_at`), coalesce(new.`updated_at`, unixepoch() * 1000));
END;--> statement-breakpoint
DROP TRIGGER IF EXISTS `sync_notes_delete`;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_notes_delete` AFTER DELETE ON `notes`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('note', old.`board_id`, 1, json_object('id', old.`board_id`, 'board_id', old.`board_id`, 'document', old.`document`, 'format', old.`format`, 'markdown', old.`markdown`, 'updated_at', old.`updated_at`), unixepoch() * 1000);
END;
