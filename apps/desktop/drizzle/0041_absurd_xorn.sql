CREATE TABLE `chapter_tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`tag` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`face_group_id` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`name` text,
	`candidates` text DEFAULT '[]' NOT NULL,
	`evidence` text DEFAULT '' NOT NULL,
	`resolved_by` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapter_tags_chapter_tag_unique` ON `chapter_tags` (`chapter_id`,`tag`);--> statement-breakpoint
ALTER TABLE `narration_results` ADD `template` text;