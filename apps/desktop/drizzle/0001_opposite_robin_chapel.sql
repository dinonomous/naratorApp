CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`rel_path` text NOT NULL,
	`original_name` text,
	`hash` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
