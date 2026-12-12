CREATE TABLE `series_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`from_chapter` integer NOT NULL,
	`to_chapter` integer,
	`skip_chapters` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'planned' NOT NULL,
	`paused_reason` text,
	`started_by` text,
	`policy` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `series_jobs_series_slug_idx` ON `series_jobs` (`series_slug`);