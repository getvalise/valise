CREATE TABLE `transcript_mentions` (
	`transcript_id` text NOT NULL,
	`ref` text NOT NULL,
	PRIMARY KEY(`transcript_id`, `ref`),
	FOREIGN KEY (`transcript_id`) REFERENCES `transcripts`(`transcript_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `transcript_mentions_ref` ON `transcript_mentions` (`ref`,`transcript_id`);--> statement-breakpoint
ALTER TABLE `transcripts` ADD `log_version` integer;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `prompts` integer;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `tool_calls` integer;--> statement-breakpoint
ALTER TABLE `transcripts` ADD `errors` integer;--> statement-breakpoint
CREATE INDEX `transcripts_unmoved` ON `transcripts` (`updated_at`) WHERE "transcripts"."log_version" IS NULL;