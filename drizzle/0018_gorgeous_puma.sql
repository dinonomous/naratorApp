CREATE TABLE `music_tracks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`asset_id` text NOT NULL,
	`emotion` text NOT NULL,
	`gain` real DEFAULT 0.18 NOT NULL,
	`duration_seconds` real,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `music_tracks_asset_emotion_idx` ON `music_tracks` (`asset_id`,`emotion`);--> statement-breakpoint
CREATE INDEX `music_tracks_emotion_idx` ON `music_tracks` (`emotion`);--> statement-breakpoint
ALTER TABLE `audio_layers` ADD `clip_seconds` real;--> statement-breakpoint
ALTER TABLE `audio_layers` ADD `fade_seconds` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `audio_layers` ADD `music_emotion` text;