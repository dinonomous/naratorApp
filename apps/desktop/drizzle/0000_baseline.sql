CREATE TABLE `analytics_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`props` text,
	`client_ts` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `analytics_outbox_client_ts_idx` ON `analytics_outbox` (`client_ts`);--> statement-breakpoint
CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`origin` text DEFAULT 'generated' NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`rel_path` text NOT NULL,
	`original_name` text,
	`hash` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audio_layers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`start_seconds` real DEFAULT 0 NOT NULL,
	`gain` real DEFAULT 1 NOT NULL,
	`track` integer DEFAULT 0 NOT NULL,
	`duration_seconds` real,
	`clip_seconds` real,
	`source_offset_seconds` real DEFAULT 0 NOT NULL,
	`loop_seconds` real,
	`fade_seconds` real DEFAULT 0 NOT NULL,
	`music_emotion` text,
	`label` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audio_layers_chapter_id_idx` ON `audio_layers` (`chapter_id`);--> statement-breakpoint
CREATE TABLE `audio_results` (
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
CREATE INDEX `audio_results_panel_id_idx` ON `audio_results` (`panel_id`);--> statement-breakpoint
CREATE TABLE `cache_entries` (
	`rel_path` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`size` integer NOT NULL,
	`created_at_ms` integer NOT NULL,
	`last_accessed_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cache_entries_last_accessed_idx` ON `cache_entries` (`last_accessed_at_ms`);--> statement-breakpoint
CREATE TABLE `cast_member_refs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cast_member_id` integer NOT NULL,
	`asset_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`embedding` blob,
	`source_face_id` integer,
	`chapter_number` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`cast_member_id`) REFERENCES `cast_members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cast_member_refs_cast_member_id_idx` ON `cast_member_refs` (`cast_member_id`);--> statement-breakpoint
CREATE TABLE `cast_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`name` text NOT NULL,
	`aliases` text DEFAULT '[]' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`first_seen_chapter` integer DEFAULT 0 NOT NULL,
	`first_seen_panel` integer DEFAULT 0 NOT NULL,
	`centroid` blob,
	`centroid_mean` blob,
	`centroid_scale` real,
	`embedding_model` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cast_members_series_slug_name_unique` ON `cast_members` (`series_slug`,`name`);--> statement-breakpoint
CREATE TABLE `chapter_image_strips` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`strip_index` integer NOT NULL,
	`asset_id` text NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`offset_y` integer NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapter_image_strips_chapter_index_unique` ON `chapter_image_strips` (`chapter_id`,`strip_index`);--> statement-breakpoint
CREATE TABLE `chapter_ranges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`chapter_ids_json` text NOT NULL,
	`outro_text` text,
	`outro_prompt` text DEFAULT '' NOT NULL,
	`intro_enabled` integer DEFAULT false NOT NULL,
	`intro_style` text DEFAULT 'hook_recap' NOT NULL,
	`intro_ask` text DEFAULT 'none' NOT NULL,
	`intro_prompt` text DEFAULT '' NOT NULL,
	`intro_script` text,
	`intro_asset_id` text,
	`intro_key` text,
	`intro_cues` text,
	`video_intro_key` text,
	`part_label` text,
	`thumbnail_prompt` text DEFAULT '' NOT NULL,
	`thumbnail_asset_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`video_asset_id` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intro_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`thumbnail_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `chapter_ranges_series_slug_idx` ON `chapter_ranges` (`series_slug`);--> statement-breakpoint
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
CREATE TABLE `chapter_tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`tag` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`face_group_id` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`name` text,
	`candidates` text DEFAULT '[]' NOT NULL,
	`evidence` text DEFAULT '' NOT NULL,
	`resolved_by` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapter_tags_chapter_tag_unique` ON `chapter_tags` (`chapter_id`,`tag`);--> statement-breakpoint
CREATE TABLE `chapters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`chapter_number` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`panel_count` integer DEFAULT 0 NOT NULL,
	`video_asset_id` text,
	`video_watermark` text,
	`source_url` text,
	`raw_image_asset_id` text,
	`raw_image_width` integer,
	`raw_image_height` integer,
	`raw_image_revision` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raw_image_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_series_slug_chapter_number_unique` ON `chapters` (`series_slug`,`chapter_number`);--> statement-breakpoint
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
CREATE INDEX `face_groups_cast_member_id_idx` ON `face_groups` (`cast_member_id`);--> statement-breakpoint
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
CREATE TABLE `llm_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`served_by` text,
	`series_slug` text,
	`chapter_number` integer,
	`stage` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`latency_ms` integer DEFAULT 0 NOT NULL,
	`ok` integer NOT NULL,
	`error` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `llm_calls_created_at_idx` ON `llm_calls` (`created_at`);--> statement-breakpoint
CREATE INDEX `llm_calls_chapter_idx` ON `llm_calls` (`series_slug`,`chapter_number`);--> statement-breakpoint
CREATE TABLE `music_analysis` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`duration_seconds` real,
	`loudness_lufs` real,
	`loudness_range` real,
	`true_peak_db` real,
	`rms_db` real,
	`peak_db` real,
	`entropy` real,
	`lead_in_seconds` real DEFAULT 0 NOT NULL,
	`tail_seconds` real DEFAULT 0 NOT NULL,
	`energy` real,
	`analyzer_version` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `music_tracks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`asset_id` text NOT NULL,
	`emotion` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `music_tracks_asset_emotion_idx` ON `music_tracks` (`asset_id`,`emotion`);--> statement-breakpoint
CREATE INDEX `music_tracks_emotion_idx` ON `music_tracks` (`emotion`);--> statement-breakpoint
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
	`template` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `narration_results_panel_id_idx` ON `narration_results` (`panel_id`);--> statement-breakpoint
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
	`embedding` blob,
	`embedding_model` text,
	`group_id` integer,
	`rejected_name` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`group_id`) REFERENCES `face_groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `panel_faces_panel_id_idx` ON `panel_faces` (`panel_id`);--> statement-breakpoint
CREATE INDEX `panel_faces_group_id_idx` ON `panel_faces` (`group_id`);--> statement-breakpoint
CREATE TABLE `panels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chapter_id` integer NOT NULL,
	`scene_id` integer NOT NULL,
	`panel_index` integer NOT NULL,
	`bbox_x1` integer,
	`bbox_y1` integer,
	`bbox_x2` integer,
	`bbox_y2` integer,
	`trim_bbox` text,
	`auto_trim_bbox` text,
	`bubbles_model` text,
	`text_only` integer,
	`width` integer,
	`height` integer,
	`video_effect` text DEFAULT '' NOT NULL,
	`keep_text` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`chapter_id`) REFERENCES `chapters`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `panels_chapter_id_panel_index_unique` ON `panels` (`chapter_id`,`panel_index`);--> statement-breakpoint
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
	`cover_asset_id` text,
	`thumbnail_fingerprint` text,
	`source_id` text,
	`source_external_id` text,
	`end_credits_asset_id` text,
	`genre` text DEFAULT '' NOT NULL,
	`default_tone` text DEFAULT '' NOT NULL,
	`user_hints` text DEFAULT '' NOT NULL,
	`narrator_mode` text DEFAULT '' NOT NULL,
	`narration_person` text DEFAULT '' NOT NULL,
	`narrator_voice_path` text DEFAULT '' NOT NULL,
	`remove_text` text DEFAULT 'off' NOT NULL,
	`voice_profile` text,
	`thumbnail_prompt` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`thumbnail_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cover_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`end_credits_asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `speaker_labels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`panel_id` integer NOT NULL,
	`bx1` integer NOT NULL,
	`by1` integer NOT NULL,
	`bx2` integer NOT NULL,
	`by2` integer NOT NULL,
	`speaker` text NOT NULL,
	`thought` integer DEFAULT false NOT NULL,
	`fx1` integer,
	`fy1` integer,
	`fx2` integer,
	`fy2` integer,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`panel_id`) REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `speaker_labels_panel_id_idx` ON `speaker_labels` (`panel_id`);--> statement-breakpoint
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