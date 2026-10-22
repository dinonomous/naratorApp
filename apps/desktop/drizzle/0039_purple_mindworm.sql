CREATE TABLE `speaker_labels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`bx1` integer NOT NULL,
	`by1` integer NOT NULL,
	`bx2` integer NOT NULL,
	`by2` integer NOT NULL,
	`speaker` text NOT NULL,
	`fx1` integer,
	`fy1` integer,
	`fx2` integer,
	`fy2` integer,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `speaker_labels_panel_id_idx` ON `speaker_labels` (`panel_id`);