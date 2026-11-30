-- valise:by-hand rebuilds todos and todo_updates to widen two CHECKs: todos.state gains failed and canceled, todo_updates.kind gains failed and canceled (todo:tdo_222f00d4-0a99-4aca-b6ce-4df82243add3, ADR-0018 amendment of 2026-11-29)
-- SQLite cannot alter a CHECK, so each table is rebuilt. Rowids are copied, so rowid tie-breaks keep their order.
-- D1 enforces foreign keys and ignores PRAGMA foreign_keys. todo_updates is referenced by nothing, so it takes drizzle's copy, drop and rename.
-- todos is referenced by todo_updates, todo_comments, todo_attachments and todo_relations. Dropping it raises SQLite's deferred-violation count by one per child row, and a rename never lowers it again; inserting each row back into a table already named todos does. So todos is copied out, dropped, recreated under its own name and refilled, inside defer_foreign_keys, and commit finds the count back at zero.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_todo_updates` (
	`update_id` text PRIMARY KEY NOT NULL,
	`todo_id` text NOT NULL,
	`kind` text NOT NULL,
	`author` text NOT NULL,
	`session_name` text,
	`token` integer,
	`body` text DEFAULT '' NOT NULL,
	`summary` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`todo_id`) REFERENCES `todos`(`todo_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "todo_updates_kind_check" CHECK("kind" IN ('progress','claim','release','complete','blocked','failed','canceled'))
);
--> statement-breakpoint
INSERT INTO `__new_todo_updates`("rowid", "update_id", "todo_id", "kind", "author", "session_name", "token", "body", "summary", "created_at") SELECT "rowid", "update_id", "todo_id", "kind", "author", "session_name", "token", "body", "summary", "created_at" FROM `todo_updates`;--> statement-breakpoint
DROP TABLE `todo_updates`;--> statement-breakpoint
ALTER TABLE `__new_todo_updates` RENAME TO `todo_updates`;--> statement-breakpoint
CREATE INDEX `todo_updates_todo` ON `todo_updates` (`todo_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `__old_todos` AS SELECT "rowid" AS "old_rowid", * FROM `todos`;--> statement-breakpoint
DROP TABLE `todos`;--> statement-breakpoint
CREATE TABLE `todos` (
	`todo_id` text PRIMARY KEY NOT NULL,
	`user_id` text DEFAULT 'local' NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`project` text,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`lease_holder` text,
	`holder_session` text,
	`lease_expires_at` integer,
	`fencing_token` integer DEFAULT 0 NOT NULL,
	`mirror_generation` integer DEFAULT 0 NOT NULL,
	`blocked_on` text,
	`refs_json` text DEFAULT '[]' NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text DEFAULT 'unknown' NOT NULL,
	`source_session` text,
	`source_session_name` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	CONSTRAINT "todos_state_check" CHECK("state" IN ('pending','claimed','done','blocked','failed','canceled'))
);
--> statement-breakpoint
INSERT INTO `todos`("rowid", "todo_id", "user_id", "title", "body", "project", "tags_json", "state", "lease_holder", "holder_session", "lease_expires_at", "fencing_token", "mirror_generation", "blocked_on", "refs_json", "source_agent", "source_client", "source_session", "source_session_name", "created_at", "updated_at", "completed_at") SELECT "old_rowid", "todo_id", "user_id", "title", "body", "project", "tags_json", "state", "lease_holder", "holder_session", "lease_expires_at", "fencing_token", "mirror_generation", "blocked_on", "refs_json", "source_agent", "source_client", "source_session", "source_session_name", "created_at", "updated_at", "completed_at" FROM `__old_todos` ORDER BY "old_rowid";--> statement-breakpoint
DROP TABLE `__old_todos`;--> statement-breakpoint
CREATE INDEX `todos_state` ON `todos` (`state`,`updated_at`);--> statement-breakpoint
CREATE INDEX `todos_project` ON `todos` (`project`);--> statement-breakpoint
CREATE INDEX `todos_user_state` ON `todos` (`user_id`,`state`,`updated_at`);
