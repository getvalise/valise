ALTER TABLE `sources` ADD `enrichment_due_at` integer DEFAULT 0;--> statement-breakpoint
CREATE INDEX `sources_enrichment_due` ON `sources` (`enrichment_due_at`) WHERE "sources"."enrichment_due_at" IS NOT NULL;--> statement-breakpoint
-- Hand-written below: drizzle-kit does not generate triggers. Do not
-- regenerate this migration after release; use a new one.
-- Every input of WAITING in app/concepts/source-enrichment.ts makes its
-- source due, whichever path writes it, so the minute drain reads only due
-- sources instead of every source (9.1M rows a day on 2026-11-28).
CREATE TRIGGER sources_enrichment_due AFTER UPDATE OF revision, notes, archived_at ON sources
WHEN OLD.revision IS NOT NEW.revision OR OLD.notes IS NOT NEW.notes OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = NEW.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER source_articles_enrichment_due AFTER INSERT ON source_articles BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = NEW.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER source_articles_enrichment_due_update AFTER UPDATE OF detected, revision ON source_articles BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = NEW.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER source_revision_assets_enrichment_due AFTER INSERT ON source_revision_assets BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = NEW.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER assets_enrichment_due AFTER INSERT ON assets WHEN NEW.state = 'ready' BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE enrichment_due_at IS NOT 0
    AND source_id IN (SELECT source_id FROM source_revision_assets WHERE asset_id = NEW.asset_id);
END;
--> statement-breakpoint
CREATE TRIGGER assets_enrichment_due_update AFTER UPDATE OF state, content_type ON assets
WHEN NEW.state = 'ready' AND (OLD.state IS NOT 'ready' OR OLD.content_type IS NOT NEW.content_type)
BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE enrichment_due_at IS NOT 0
    AND source_id IN (SELECT source_id FROM source_revision_assets WHERE asset_id = NEW.asset_id);
END;
--> statement-breakpoint
CREATE TRIGGER source_enrichments_due_update AFTER UPDATE OF state, error_code, images_linked, article_revision, created_at ON source_enrichments BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = NEW.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER source_enrichments_due_delete AFTER DELETE ON source_enrichments BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE source_id = OLD.source_id AND enrichment_due_at IS NOT 0;
END;
--> statement-breakpoint
CREATE TRIGGER users_enrichment_due AFTER UPDATE OF role, email_verified ON users
WHEN OLD.role IS NOT NEW.role OR OLD.email_verified IS NOT NEW.email_verified
BEGIN
  UPDATE sources SET enrichment_due_at = 0 WHERE user_id = NEW.user_id AND archived_at IS NULL AND enrichment_due_at IS NOT 0;
END;
