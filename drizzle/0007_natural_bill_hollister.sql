CREATE TABLE `chapter_ranges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`chapter_ids_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`video_asset_id` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `chapter_ranges_series_slug_idx` ON `chapter_ranges` (`series_slug`);