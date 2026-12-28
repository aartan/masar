PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`whiteboard_id` text,
	`note_id` text,
	`author` text DEFAULT 'You' NOT NULL,
	`author_id` text,
	`parent_id` text,
	`body` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`whiteboard_id`) REFERENCES `whiteboards`(`board_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`board_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Existing databases predate the collaboration columns, so the copy must not
-- reference them. Legacy comments keep their free-text author with a null
-- author_id (no fabricated identities); deleted defaults to false.
INSERT INTO `__new_comments`("id", "task_id", "whiteboard_id", "note_id", "author", "author_id", "parent_id", "body", "deleted", "created_at", "updated_at")
	SELECT "id", "task_id", NULL, NULL, "author", NULL, NULL, "body", 0, "created_at", "updated_at" FROM `comments`;--> statement-breakpoint
DROP TABLE `comments`;--> statement-breakpoint
ALTER TABLE `__new_comments` RENAME TO `comments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `comments_task_idx` ON `comments` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comments_whiteboard_idx` ON `comments` (`whiteboard_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comments_note_idx` ON `comments` (`note_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comments_parent_idx` ON `comments` (`parent_id`);--> statement-breakpoint
-- Dropping the old table removed the outbox triggers; recreate them against
-- the rebuilt table with the collaboration columns in the captured payload.
CREATE TRIGGER IF NOT EXISTS `sync_comments_insert` AFTER INSERT ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', new.`id`, 0, json_object('id', new.`id`, 'task_id', new.`task_id`, 'whiteboard_id', new.`whiteboard_id`, 'note_id', new.`note_id`, 'author', new.`author`, 'author_id', new.`author_id`, 'parent_id', new.`parent_id`, 'body', new.`body`, 'deleted', new.`deleted`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_comments_update` AFTER UPDATE ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', new.`id`, 0, json_object('id', new.`id`, 'task_id', new.`task_id`, 'whiteboard_id', new.`whiteboard_id`, 'note_id', new.`note_id`, 'author', new.`author`, 'author_id', new.`author_id`, 'parent_id', new.`parent_id`, 'body', new.`body`, 'deleted', new.`deleted`, 'created_at', new.`created_at`, 'updated_at', coalesce(new.`updated_at`, new.`created_at`)), coalesce(new.`updated_at`, new.`created_at`, unixepoch() * 1000));
END;--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sync_comments_delete` AFTER DELETE ON `comments`
WHEN (SELECT coalesce(`applying`, 0) FROM `sync_state` WHERE `id` = 1) = 0
BEGIN
  INSERT INTO `sync_changes` (`entity_type`, `entity_id`, `deleted`, `data`, `updated_at`)
  VALUES ('comment', old.`id`, 1, json_object('id', old.`id`, 'task_id', old.`task_id`, 'whiteboard_id', old.`whiteboard_id`, 'note_id', old.`note_id`, 'author', old.`author`, 'author_id', old.`author_id`, 'parent_id', old.`parent_id`, 'body', old.`body`, 'deleted', old.`deleted`, 'created_at', old.`created_at`, 'updated_at', coalesce(old.`updated_at`, old.`created_at`)), unixepoch() * 1000);
END;
