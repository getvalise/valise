CREATE TABLE `pages` (
	`page_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`visibility` text NOT NULL,
	`slug` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`asset_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "pages_visibility_check" CHECK("pages"."visibility" IN ('public','private'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pages_asset` ON `pages` (`asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `pages_slug` ON `pages` (`slug`);--> statement-breakpoint
CREATE INDEX `pages_user` ON `pages` (`user_id`,`created_at`);