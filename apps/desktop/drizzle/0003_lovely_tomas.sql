CREATE TABLE `text_labels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`x1` integer NOT NULL,
	`y1` integer NOT NULL,
	`x2` integer NOT NULL,
	`y2` integer NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `text_labels_panel_id_idx` ON `text_labels` (`panel_id`);--> statement-breakpoint
CREATE TABLE `text_reviews` (
	`panel_id` integer PRIMARY KEY NOT NULL,
	`text_only` integer NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
