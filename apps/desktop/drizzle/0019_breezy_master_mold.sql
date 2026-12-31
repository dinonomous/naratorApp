CREATE TABLE `connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connector_id` text NOT NULL,
	`label` text NOT NULL,
	`remote_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`meta` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `connector_cache` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`connector_id` text NOT NULL,
	`resource` text NOT NULL,
	`remote_id` text NOT NULL,
	`data` text NOT NULL,
	`fetched_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connector_cache_unique_idx` ON `connector_cache` (`connection_id`,`resource`,`remote_id`);--> statement-breakpoint
CREATE TABLE `connector_syncs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`resource` text NOT NULL,
	`synced_at` text,
	`error` text,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connector_syncs_unique_idx` ON `connector_syncs` (`connection_id`,`resource`);--> statement-breakpoint
CREATE TABLE `publications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`capability` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`input` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`result` text,
	`remote_id` text,
	`remote_url` text,
	`progress` integer,
	`error` text,
	`error_kind` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `publications_idempotency_key_idx` ON `publications` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `publications_connection_idx` ON `publications` (`connection_id`);--> statement-breakpoint
CREATE TABLE `publish_defaults` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`kind` text NOT NULL,
	`title_template` text,
	`description_template` text,
	`tags_json` text,
	`category_id` text,
	`visibility` text,
	`made_for_kids` integer,
	`synthetic_content` integer,
	`playlist_ids_json` text,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `publish_defaults_unique_idx` ON `publish_defaults` (`series_slug`,`kind`);--> statement-breakpoint
CREATE TABLE `series_playlists` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`series_slug` text NOT NULL,
	`connection_id` integer NOT NULL,
	`playlist_id` text NOT NULL,
	`role` text,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `series_playlists_unique_idx` ON `series_playlists` (`series_slug`,`connection_id`,`playlist_id`);--> statement-breakpoint
CREATE TABLE `upload_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`series_slug` text,
	`source_kind` text NOT NULL,
	`source_id` text NOT NULL,
	`video_asset_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`visibility` text DEFAULT 'private' NOT NULL,
	`scheduled_at` text,
	`made_for_kids` integer DEFAULT false NOT NULL,
	`synthetic_content` integer,
	`category_id` text,
	`playlist_ids_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`steps_json` text DEFAULT '{}' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`remote_id` text,
	`remote_url` text,
	`error` text,
	`error_kind` text,
	`idempotency_key` text NOT NULL,
	`publication_id` integer,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`updated_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`series_slug`) REFERENCES `series`(`slug`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`publication_id`) REFERENCES `publications`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `upload_jobs_connection_idx` ON `upload_jobs` (`connection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `upload_jobs_idempotency_idx` ON `upload_jobs` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `upload_jobs_status_idx` ON `upload_jobs` (`status`);