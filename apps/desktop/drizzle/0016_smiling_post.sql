CREATE TABLE `chapter_animations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`top` integer NOT NULL,
	`height` integer NOT NULL,
	`frame_count` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `chapter_animations_chapter_idx` ON `chapter_animations` (`chapter_id`);