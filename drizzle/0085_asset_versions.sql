CREATE TABLE `asset_versions` (
	`asset_id` text NOT NULL,
	`version` integer NOT NULL,
	`object_id` text NOT NULL,
	`file_name` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`source_agent` text NOT NULL,
	`source_client` text NOT NULL,
	`source_session` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`asset_id`, `version`),
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`asset_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`object_id`) REFERENCES `objects`(`object_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `asset_versions_object` ON `asset_versions` (`object_id`);--> statement-breakpoint
ALTER TABLE `assets` ADD `version_of` text;--> statement-breakpoint
-- Version 1 of every file already ready, from its own row. ADR-0026,
-- amendment of 2026-11-30.
INSERT INTO asset_versions (asset_id, version, object_id, file_name, note, source_agent, source_client, source_session, created_at)
SELECT asset_id, 1, object_id, file_name, '', source_agent, source_client, source_session, COALESCE(finalized_at, created_at)
  FROM assets WHERE state = 'ready' AND object_id IS NOT NULL;
--> statement-breakpoint
-- Every writer, a pre-deploy Worker and a portable import included, gets
-- version 1 the moment a file first has its object. A pending version
-- upload never gets an object of its own: finalize repoints the asset it
-- versions and deletes it.
CREATE TRIGGER assets_first_version_insert AFTER INSERT ON assets
WHEN NEW.object_id IS NOT NULL AND NEW.version_of IS NULL BEGIN
  INSERT OR IGNORE INTO asset_versions (asset_id, version, object_id, file_name, note, source_agent, source_client, source_session, created_at)
  VALUES (NEW.asset_id, 1, NEW.object_id, NEW.file_name, '', NEW.source_agent, NEW.source_client, NEW.source_session, COALESCE(NEW.finalized_at, NEW.created_at));
END;
--> statement-breakpoint
CREATE TRIGGER assets_first_version_update AFTER UPDATE OF object_id ON assets
WHEN OLD.object_id IS NULL AND NEW.object_id IS NOT NULL AND NEW.version_of IS NULL BEGIN
  INSERT OR IGNORE INTO asset_versions (asset_id, version, object_id, file_name, note, source_agent, source_client, source_session, created_at)
  VALUES (NEW.asset_id, 1, NEW.object_id, NEW.file_name, '', NEW.source_agent, NEW.source_client, NEW.source_session, COALESCE(NEW.finalized_at, NEW.updated_at));
END;
