ALTER TABLE `series` ADD `full_recap_status` text DEFAULT 'idle' NOT NULL;--> statement-breakpoint
ALTER TABLE `series` ADD `full_recap_key` text;