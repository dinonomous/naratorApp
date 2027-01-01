CREATE TABLE `series_syncs` (
	`series_slug` text PRIMARY KEY NOT NULL,
	`watched` integer DEFAULT true NOT NULL,
	`last_checked_at_ms` integer,
	`last_success_at_ms` integer,
	`last_error` text,
	`fail_count` integer DEFAULT 0 NOT NULL,
	`last_seen_chapter` integer,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE cascade
);
