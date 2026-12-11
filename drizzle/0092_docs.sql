CREATE TABLE `doc_comments` (
	`comment_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`doc_id` text NOT NULL,
	`user_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text NOT NULL,
	`source_session` text,
	`source_session_name` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `doc_threads`(`thread_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`doc_id`) REFERENCES `docs`(`doc_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `doc_comments_thread` ON `doc_comments` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `doc_comments_doc` ON `doc_comments` (`doc_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `doc_revisions` (
	`revision_id` text PRIMARY KEY NOT NULL,
	`doc_id` text NOT NULL,
	`user_id` text NOT NULL,
	`revision` integer NOT NULL,
	`body` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`author` text NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text NOT NULL,
	`source_session` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`doc_id`) REFERENCES `docs`(`doc_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `doc_revisions_doc_revision` ON `doc_revisions` (`doc_id`,`revision`);--> statement-breakpoint
CREATE TABLE `doc_threads` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`doc_id` text NOT NULL,
	`user_id` text NOT NULL,
	`quote` text DEFAULT '' NOT NULL,
	`prefix` text DEFAULT '' NOT NULL,
	`suffix` text DEFAULT '' NOT NULL,
	`revision` integer NOT NULL,
	`state` text NOT NULL,
	`waiting_on` text,
	`resolved_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`doc_id`) REFERENCES `docs`(`doc_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `doc_threads_doc_state` ON `doc_threads` (`doc_id`,`state`);--> statement-breakpoint
CREATE INDEX `doc_threads_user_state` ON `doc_threads` (`user_id`,`state`,`updated_at`);--> statement-breakpoint
CREATE TABLE `docs` (
	`doc_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`revision` integer NOT NULL,
	`project` text,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`refs_json` text DEFAULT '[]' NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text NOT NULL,
	`source_session` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE INDEX `docs_user_created` ON `docs` (`user_id`,`archived_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `docs_user_updated` ON `docs` (`user_id`,`archived_at`,`updated_at`);