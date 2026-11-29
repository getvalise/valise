CREATE TABLE `todo_board_order` (
	`user_id` text NOT NULL,
	`todo_id` text NOT NULL,
	`rank` real NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `todo_id`)
);
--> statement-breakpoint
CREATE TABLE `todo_boards` (
	`user_id` text NOT NULL,
	`project` text DEFAULT '' NOT NULL,
	`columns_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `project`)
);
