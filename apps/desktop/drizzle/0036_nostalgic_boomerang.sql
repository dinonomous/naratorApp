CREATE TABLE `chapter_image_strips` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`strip_index` integer NOT NULL,
	`asset_id` text NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`offset_y` integer NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapter_image_strips_chapter_index_unique` ON `chapter_image_strips` (`chapter_id`,`strip_index`);--> statement-breakpoint
ALTER TABLE `chapters` ADD `raw_image_width` integer;--> statement-breakpoint
ALTER TABLE `chapters` ADD `raw_image_height` integer;--> statement-breakpoint
ALTER TABLE `chapters` ADD `raw_image_revision` text;