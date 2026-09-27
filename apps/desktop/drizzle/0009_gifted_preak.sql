ALTER TABLE `chapter_ranges` ADD `part_label` text;--> statement-breakpoint
ALTER TABLE `chapter_ranges` ADD `thumbnail_asset_id` text REFERENCES assets(id);