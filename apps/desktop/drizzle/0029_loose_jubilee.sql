CREATE TABLE `analytics_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`props` text,
	`client_ts` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `analytics_outbox_client_ts_idx` ON `analytics_outbox` (`client_ts`);