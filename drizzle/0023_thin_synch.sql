CREATE TABLE `face_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`status` text DEFAULT 'unresolved' NOT NULL,
	`cast_member_id` integer,
	`resolved_by` text,
	`sim_threshold` real NOT NULL,
	`embedding_model` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cast_member_id`) REFERENCES `cast_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `face_groups_chapter_id_idx` ON `face_groups` (`chapter_id`);--> statement-breakpoint
ALTER TABLE `panel_faces` ADD `group_id` integer REFERENCES face_groups(id);