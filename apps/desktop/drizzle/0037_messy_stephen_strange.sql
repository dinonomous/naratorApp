CREATE TABLE `cache_entries` (
	`rel_path` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`size` integer NOT NULL,
	`created_at_ms` integer NOT NULL,
	`last_accessed_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cache_entries_last_accessed_idx` ON `cache_entries` (`last_accessed_at_ms`);