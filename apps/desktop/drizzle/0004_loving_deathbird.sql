CREATE TABLE `character_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cast_member_id` integer NOT NULL,
	`chapter_number` integer NOT NULL,
	`note` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`cast_member_id`) REFERENCES `cast_members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `character_notes_member_chapter_idx` ON `character_notes` (`cast_member_id`,`chapter_number`);