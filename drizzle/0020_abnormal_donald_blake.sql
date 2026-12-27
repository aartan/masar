PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_labels` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text,
	`board_id` text,
	`project_id` text,
	`name` text NOT NULL,
	`color` text DEFAULT 'slate' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_labels`("id", "owner_id", "board_id", "project_id", "name", "color", "created_at", "updated_at") SELECT "id", NULL, "board_id", NULL, "name", "color", "created_at", "updated_at" FROM `labels`;--> statement-breakpoint
DROP TABLE `labels`;--> statement-breakpoint
ALTER TABLE `__new_labels` RENAME TO `labels`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `labels_owner_idx` ON `labels` (`owner_id`);--> statement-breakpoint
CREATE INDEX `labels_board_idx` ON `labels` (`board_id`);--> statement-breakpoint
CREATE INDEX `labels_project_idx` ON `labels` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `labels_board_name_unique` ON `labels` (`board_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `labels_project_name_unique` ON `labels` (`project_id`,`name`) WHERE "labels"."board_id" is null and "labels"."project_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `labels_global_name_unique` ON `labels` (`name`) WHERE "labels"."board_id" is null and "labels"."project_id" is null;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_labels_insert` AFTER INSERT ON `labels`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('label', new.`id`, 0, json_object('id', new.`id`, 'board_id', new.`board_id`, 'project_id', new.`project_id`, 'name', new.`name`, 'color', new.`color`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_labels_update` AFTER UPDATE ON `labels`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('label', new.`id`, 0, json_object('id', new.`id`, 'board_id', new.`board_id`, 'project_id', new.`project_id`, 'name', new.`name`, 'color', new.`color`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_labels_delete` AFTER DELETE ON `labels`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('label', old.`id`, 1, json_object('id', old.`id`, 'board_id', old.`board_id`, 'project_id', old.`project_id`, 'name', old.`name`, 'color', old.`color`, 'created_at', old.`created_at`, 'updated_at', coalesce(old.`updated_at`, old.`created_at`)), unixepoch() * 1000);
END;--> statement-breakpoint
UPDATE `labels` SET `owner_id` = (SELECT `b`.`owner_id` FROM `boards` `b` WHERE `b`.`id` = `labels`.`board_id`)
WHERE `owner_id` IS NULL AND `board_id` IS NOT NULL;--> statement-breakpoint
UPDATE `labels` SET `project_id` = (SELECT `b`.`project_id` FROM `boards` `b` WHERE `b`.`id` = `labels`.`board_id`)
WHERE `project_id` IS NULL AND `board_id` IS NOT NULL;--> statement-breakpoint
INSERT OR IGNORE INTO `task_labels` (`task_id`, `label_id`)
SELECT `tl`.`task_id`, (
  SELECT MIN(`l2`.`id`) FROM `labels` AS `l2`
  WHERE `l2`.`project_id` = (SELECT `l`.`project_id` FROM `labels` AS `l` WHERE `l`.`id` = `tl`.`label_id`)
    AND `l2`.`name` = (SELECT `l`.`name` FROM `labels` AS `l` WHERE `l`.`id` = `tl`.`label_id`)
)
FROM `task_labels` AS `tl`
WHERE `tl`.`label_id` IN (
  SELECT `dup`.`id` FROM `labels` AS `dup`
  WHERE `dup`.`project_id` IS NOT NULL
    AND `dup`.`id` <> (
      SELECT MIN(`l3`.`id`) FROM `labels` AS `l3`
      WHERE `l3`.`project_id` = `dup`.`project_id` AND `l3`.`name` = `dup`.`name`
    )
);--> statement-breakpoint
DELETE FROM `task_labels`
WHERE `label_id` IN (
  SELECT `dup`.`id` FROM `labels` AS `dup`
  WHERE `dup`.`project_id` IS NOT NULL
    AND `dup`.`id` <> (
      SELECT MIN(`l3`.`id`) FROM `labels` AS `l3`
      WHERE `l3`.`project_id` = `dup`.`project_id` AND `l3`.`name` = `dup`.`name`
    )
);--> statement-breakpoint
DELETE FROM `labels`
WHERE `id` IN (
  SELECT `dup`.`id` FROM `labels` AS `dup`
  WHERE `dup`.`project_id` IS NOT NULL
    AND `dup`.`id` <> (
      SELECT MIN(`l3`.`id`) FROM `labels` AS `l3`
      WHERE `l3`.`project_id` = `dup`.`project_id` AND `l3`.`name` = `dup`.`name`
    )
);--> statement-breakpoint
UPDATE `labels` SET `board_id` = NULL WHERE `project_id` IS NOT NULL;