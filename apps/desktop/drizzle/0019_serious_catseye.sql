CREATE TABLE `music_analysis` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`duration_seconds` real,
	`loudness_lufs` real,
	`loudness_range` real,
	`true_peak_db` real,
	`rms_db` real,
	`peak_db` real,
	`entropy` real,
	`lead_in_seconds` real DEFAULT 0 NOT NULL,
	`tail_seconds` real DEFAULT 0 NOT NULL,
	`energy` real,
	`analyzer_version` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `audio_layers` ADD `source_offset_seconds` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `audio_layers` ADD `loop` integer DEFAULT false NOT NULL;