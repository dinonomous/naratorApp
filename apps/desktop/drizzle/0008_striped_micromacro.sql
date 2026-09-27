ALTER TABLE `chapter_ranges` ADD `outro_text` text;--> statement-breakpoint
ALTER TABLE `series` ADD `end_credits_asset_id` text REFERENCES assets(id);