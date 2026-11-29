CREATE TABLE `drift_merge_items` (
	`merge_id` text NOT NULL,
	`concept` text NOT NULL,
	`item_id` text NOT NULL,
	`had_target` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`merge_id`, `concept`, `item_id`),
	FOREIGN KEY (`merge_id`) REFERENCES `drift_merges`(`merge_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `drift_merges` (
	`merge_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`run_id` text,
	`facet` text NOT NULL,
	`reason` text NOT NULL,
	`from_value` text NOT NULL,
	`to_value` text NOT NULL,
	`items` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`undone_at` integer,
	CONSTRAINT "drift_merges_facet_check" CHECK("drift_merges"."facet" IN ('project','tag','subject'))
);
--> statement-breakpoint
CREATE INDEX `drift_merges_user_created` ON `drift_merges` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `drift_merges_user_pair` ON `drift_merges` (`user_id`,`facet`,`from_value`,`to_value`);--> statement-breakpoint
CREATE TABLE `drift_questions` (
	`question_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`question_key` text NOT NULL,
	`todo_id` text NOT NULL,
	`payload_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`answered_at` integer,
	`answer` text,
	CONSTRAINT "drift_questions_answer_check" CHECK("drift_questions"."answer" IS NULL OR "drift_questions"."answer" IN ('accept','decline','expired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `drift_questions_user_key` ON `drift_questions` (`user_id`,`question_key`);--> statement-breakpoint
CREATE INDEX `drift_questions_user_open` ON `drift_questions` (`user_id`,`answered_at`);--> statement-breakpoint
CREATE TABLE `drift_runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`state` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`report_json` text DEFAULT '{}' NOT NULL,
	`error` text,
	CONSTRAINT "drift_runs_state_check" CHECK("drift_runs"."state" IN ('running','done','failed'))
);
--> statement-breakpoint
CREATE INDEX `drift_runs_user_started` ON `drift_runs` (`user_id`,`started_at`);