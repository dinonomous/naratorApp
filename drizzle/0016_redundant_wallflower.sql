CREATE TABLE `audio_layers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`start_seconds` real DEFAULT 0 NOT NULL,
	`gain` real DEFAULT 1 NOT NULL,
	`track` integer DEFAULT 0 NOT NULL,
	`duration_seconds` real,
	`label` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audio_layers_chapter_id_idx` ON `audio_layers` (`chapter_id`);