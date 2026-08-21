PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_audio_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`narration_result_id` integer NOT NULL,
	`voice` text DEFAULT '' NOT NULL,
	`speed` real DEFAULT 1 NOT NULL,
	`applied_pause` real,
	`duration_seconds` real,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`narration_result_id`) REFERENCES `narration_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_audio_results`("id", "panel_id", "narration_result_id", "voice", "speed", "applied_pause", "duration_seconds", "created_at") SELECT "id", "panel_id", "narration_result_id", "voice", "speed", "applied_pause", "duration_seconds", "created_at" FROM `audio_results`;--> statement-breakpoint
DROP TABLE `audio_results`;--> statement-breakpoint
ALTER TABLE `__new_audio_results` RENAME TO `audio_results`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `audio_results_panel_id_idx` ON `audio_results` (`panel_id`);--> statement-breakpoint
CREATE TABLE `__new_panels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`scene_id` integer NOT NULL,
	`panel_index` integer NOT NULL,
	`bbox_x1` integer,
	`bbox_y1` integer,
	`bbox_x2` integer,
	`bbox_y2` integer,
	`trim_bbox` text,
	`width` integer,
	`height` integer,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_panels`("id", "chapter_id", "scene_id", "panel_index", "bbox_x1", "bbox_y1", "bbox_x2", "bbox_y2", "trim_bbox", "width", "height", "created_at") SELECT "id", "chapter_id", "scene_id", "panel_index", "bbox_x1", "bbox_y1", "bbox_x2", "bbox_y2", "trim_bbox", "width", "height", "created_at" FROM `panels`;--> statement-breakpoint
DROP TABLE `panels`;--> statement-breakpoint
ALTER TABLE `__new_panels` RENAME TO `panels`;--> statement-breakpoint
CREATE UNIQUE INDEX `panels_chapter_id_panel_index_unique` ON `panels` (`chapter_id`,`panel_index`);--> statement-breakpoint
CREATE INDEX `panels_chapter_id_idx` ON `panels` (`chapter_id`);--> statement-breakpoint
CREATE INDEX `panels_scene_id_idx` ON `panels` (`scene_id`);