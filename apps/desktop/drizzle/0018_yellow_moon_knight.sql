CREATE TABLE `panel_rotations` (
	`panel_id` integer PRIMARY KEY NOT NULL,
	`quarter_turns` integer NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
