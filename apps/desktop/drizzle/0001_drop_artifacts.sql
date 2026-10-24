DROP TABLE `artifacts`;--> statement-breakpoint
ALTER TABLE `series` ADD `full_recap_asset_id` text REFERENCES assets(id);