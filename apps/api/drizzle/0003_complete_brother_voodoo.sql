CREATE TABLE `model_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`version` text NOT NULL,
	`file` text NOT NULL,
	`r2_key` text,
	`url` text,
	`sha256` text NOT NULL,
	`size` integer NOT NULL,
	`encrypted` integer NOT NULL,
	`wrapped_key` text,
	`min_app_version` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `model_versions_name_version` ON `model_versions` (`name`,`version`);--> statement-breakpoint
CREATE INDEX `model_versions_name` ON `model_versions` (`name`);