ALTER TABLE `chapters` ADD `title` text;--> statement-breakpoint
ALTER TABLE `chapters` ADD `kind` text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `kind_source` text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `kind_checked_at` text;--> statement-breakpoint
ALTER TABLE `chapters` ADD `kind_unsure` text;