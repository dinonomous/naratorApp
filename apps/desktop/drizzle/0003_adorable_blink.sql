CREATE TABLE `artifacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`role` text NOT NULL,
	`asset_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `artifacts_entity_type_entity_id_role_idx` ON `artifacts` (`entity_type`,`entity_id`,`role`);--> statement-breakpoint
CREATE TABLE `audio_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`narration_result_id` integer NOT NULL,
	`voice` text DEFAULT '' NOT NULL,
	`speed` real DEFAULT 1 NOT NULL,
	`asset_id` text NOT NULL,
	`applied_pause` real,
	`duration_seconds` real,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`narration_result_id`) REFERENCES `narration_results`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audio_results_panel_id_idx` ON `audio_results` (`panel_id`);--> statement-breakpoint
CREATE TABLE `chapter_summaries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`type` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `chapter_summaries_chapter_id_type_idx` ON `chapter_summaries` (`chapter_id`,`type`);--> statement-breakpoint
CREATE TABLE `chapters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`chapter_number` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`panel_count` integer DEFAULT 0 NOT NULL,
	`video_asset_id` text,
	`source_url` text,
	`raw_image_asset_id` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raw_image_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_series_slug_chapter_number_unique` ON `chapters` (`series_slug`,`chapter_number`);--> statement-breakpoint
CREATE INDEX `chapters_series_slug_idx` ON `chapters` (`series_slug`);--> statement-breakpoint
CREATE TABLE `character_references` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`character_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`character_id`) REFERENCES `characters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `character_references_character_id_idx` ON `character_references` (`character_id`);--> statement-breakpoint
CREATE TABLE `characters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`first_seen_chapter` integer DEFAULT 0 NOT NULL,
	`first_seen_panel` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `characters_series_slug_name_unique` ON `characters` (`series_slug`,`name`);--> statement-breakpoint
CREATE INDEX `characters_series_slug_idx` ON `characters` (`series_slug`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`depends_on` integer,
	`payload_json` text,
	`started_at` text,
	`finished_at` text,
	`error` text,
	`worker` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_entity_type_entity_id_type_idx` ON `jobs` (`entity_type`,`entity_id`,`type`);--> statement-breakpoint
CREATE TABLE `narration_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`emotion` text DEFAULT 'neutral' NOT NULL,
	`intensity` real DEFAULT 0 NOT NULL,
	`duration` real,
	`voice_speed` real,
	`voice_tension` real,
	`voice_pause` real,
	`exaggeration` real,
	`delivery` text,
	`open_hook` text,
	`resolved_hook` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `narration_results_panel_id_idx` ON `narration_results` (`panel_id`);--> statement-breakpoint
CREATE TABLE `ocr_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`confidence` real,
	`boxes_json` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ocr_results_panel_id_idx` ON `ocr_results` (`panel_id`);--> statement-breakpoint
CREATE TABLE `panels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`scene_id` integer NOT NULL,
	`panel_index` integer NOT NULL,
	`image_asset_id` text NOT NULL,
	`bbox_x1` integer,
	`bbox_y1` integer,
	`bbox_x2` integer,
	`bbox_y2` integer,
	`trim_bbox` text,
	`width` integer,
	`height` integer,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`image_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `panels_chapter_id_panel_index_unique` ON `panels` (`chapter_id`,`panel_index`);--> statement-breakpoint
CREATE INDEX `panels_chapter_id_idx` ON `panels` (`chapter_id`);--> statement-breakpoint
CREATE INDEX `panels_scene_id_idx` ON `panels` (`scene_id`);--> statement-breakpoint
CREATE TABLE `scenes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`scene_index` integer NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scenes_chapter_id_scene_index_unique` ON `scenes` (`chapter_id`,`scene_index`);--> statement-breakpoint
CREATE TABLE `series` (
	`slug` text PRIMARY KEY NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`thumbnail_asset_id` text,
	`genre` text DEFAULT '' NOT NULL,
	`default_tone` text DEFAULT '' NOT NULL,
	`user_hints` text DEFAULT '' NOT NULL,
	`narrator_mode` text DEFAULT '' NOT NULL,
	`narration_person` text DEFAULT '' NOT NULL,
	`narrator_voice_path` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`thumbnail_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `story_state` (
	`series_slug` text PRIMARY KEY NOT NULL,
	`state_json` text DEFAULT '{"totalSummary":"","openHooks":[],"recentChunks":[]}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `vision_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`scene` text,
	`continuity` text,
	`environment` text,
	`character_dialogue` text,
	`is_meaningful` integer DEFAULT true NOT NULL,
	`extraction_failed` integer DEFAULT false NOT NULL,
	`skip_reason` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `vision_results_panel_id_idx` ON `vision_results` (`panel_id`);