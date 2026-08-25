CREATE TABLE `panel_faces` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`x1` integer NOT NULL,
	`y1` integer NOT NULL,
	`x2` integer NOT NULL,
	`y2` integer NOT NULL,
	`name` text,
	`best` text DEFAULT '' NOT NULL,
	`gap` real DEFAULT 0 NOT NULL,
	`detect_conf` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `panel_faces_panel_id_idx` ON `panel_faces` (`panel_id`);