CREATE TABLE `panel_bubbles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`kind` text NOT NULL,
	`x1` integer NOT NULL,
	`y1` integer NOT NULL,
	`x2` integer NOT NULL,
	`y2` integer NOT NULL,
	`conf` real DEFAULT 0 NOT NULL,
	`model` text NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `panel_bubbles_panel_id_idx` ON `panel_bubbles` (`panel_id`);--> statement-breakpoint
ALTER TABLE `panels` ADD `auto_trim_bbox` text;--> statement-breakpoint
ALTER TABLE `panels` ADD `bubbles_model` text;