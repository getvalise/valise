CREATE TABLE `job_health` (
	`user_id` text NOT NULL,
	`job` text NOT NULL,
	`last_ok_at` integer,
	`last_failed_at` integer,
	`last_error` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`expect_every` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `job`)
);
