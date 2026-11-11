CREATE TABLE `shorts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`direction` text DEFAULT '' NOT NULL,
	`script` text DEFAULT '{"version":1,"chapters":[],"sentences":[],"cta":"","postCopy":""}' NOT NULL,
	`music_asset_id` text,
	`drop_seconds` real,
	`music_level_db` real DEFAULT 0 NOT NULL,
	`voice_speed` real DEFAULT 1 NOT NULL,
	`video_asset_id` text,
	`voice_only_asset_id` text,
	`render_key` text DEFAULT '' NOT NULL,
	`error` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`music_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`voice_only_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `shorts_series_slug_idx` ON `shorts` (`series_slug`);