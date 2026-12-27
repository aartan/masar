CREATE TABLE `task_dependencies` (
	`task_id` text NOT NULL,
	`depends_on_task_id` text NOT NULL,
	PRIMARY KEY(`task_id`, `depends_on_task_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`depends_on_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_dependencies_depends_on_idx` ON `task_dependencies` (`depends_on_task_id`);--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_task_dependencies_insert` AFTER INSERT ON `task_dependencies`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('task_dependency', new.`task_id` || ':' || new.`depends_on_task_id`, 0, json_object('task_id', new.`task_id`, 'depends_on_task_id', new.`depends_on_task_id`), unixepoch() * 1000);
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_task_dependencies_delete` AFTER DELETE ON `task_dependencies`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('task_dependency', old.`task_id` || ':' || old.`depends_on_task_id`, 1, json_object('task_id', old.`task_id`, 'depends_on_task_id', old.`depends_on_task_id`), unixepoch() * 1000);
END;