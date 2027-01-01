CREATE TABLE `notification_states` (
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`pending` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`account_id`, `kind`, `target_id`)
);
--> statement-breakpoint
CREATE INDEX `notification_states_pending_idx` ON `notification_states` (`account_id`,`pending`);