CREATE TABLE `memory_promotions` (
	`proposal_id` text NOT NULL,
	`memory_id` text NOT NULL,
	`user_id` text NOT NULL,
	`todo_id` text NOT NULL,
	`signal` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`document` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`settled_at` integer,
	PRIMARY KEY(`proposal_id`, `memory_id`),
	FOREIGN KEY (`memory_id`) REFERENCES `memories`(`memory_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_promotions_memory` ON `memory_promotions` (`memory_id`,`state`);--> statement-breakpoint
CREATE INDEX `memory_promotions_user` ON `memory_promotions` (`user_id`,`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `promotion_runs` (
	`run_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`proposing` integer DEFAULT 0 NOT NULL,
	`state` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`report_json` text,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `promotion_runs_user` ON `promotion_runs` (`user_id`,`proposing`,`started_at`);