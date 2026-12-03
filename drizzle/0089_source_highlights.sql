CREATE TABLE `source_highlights` (
	`highlight_id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`user_id` text NOT NULL,
	`quote` text NOT NULL,
	`prefix` text DEFAULT '' NOT NULL,
	`suffix` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text NOT NULL,
	`source_session` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`removed_at` integer,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`source_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "source_highlight_quote" CHECK(length("source_highlights"."quote") BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE INDEX `source_highlights_source` ON `source_highlights` (`user_id`,`source_id`,`created_at`);