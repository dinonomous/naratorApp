CREATE TABLE `cast_member_refs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cast_member_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`embedding` blob,
	`chapter_number` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`cast_member_id`) REFERENCES `cast_members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cast_member_refs_cast_member_id_idx` ON `cast_member_refs` (`cast_member_id`);--> statement-breakpoint
CREATE TABLE `cast_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`first_seen_chapter` integer DEFAULT 0 NOT NULL,
	`first_seen_panel` integer DEFAULT 0 NOT NULL,
	`centroid` blob,
	`centroid_mean` blob,
	`embedding_model` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cast_members_series_slug_name_unique` ON `cast_members` (`series_slug`,`name`);--> statement-breakpoint
CREATE INDEX `cast_members_series_slug_idx` ON `cast_members` (`series_slug`);