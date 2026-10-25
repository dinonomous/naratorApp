ALTER TABLE `audio_results` ADD `word_timings` text;--> statement-breakpoint
ALTER TABLE `audio_results` ADD `aligner` text;--> statement-breakpoint
ALTER TABLE `narration_results` ADD `language` text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE `narration_results` ADD `source_narration_id` integer;--> statement-breakpoint
CREATE INDEX `narration_results_panel_language_idx` ON `narration_results` (`panel_id`,`language`,`id`);