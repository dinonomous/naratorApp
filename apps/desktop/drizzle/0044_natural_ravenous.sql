ALTER TABLE `chapter_ranges` ADD `intro_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_style` text DEFAULT 'hook_recap' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_ask` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_prompt` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_script` text;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_asset_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `intro_key` text;