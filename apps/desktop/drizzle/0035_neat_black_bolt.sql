ALTER TABLE `panels` ADD `keep_text` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `series` ADD `remove_text` text DEFAULT 'off' NOT NULL;