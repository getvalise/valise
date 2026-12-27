CREATE TABLE `source_article_images` (
	`source_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`images_json` text DEFAULT '[]' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`due_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `sources`(`source_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `source_article_images_due` ON `source_article_images` (`due_at`) WHERE "source_article_images"."due_at" IS NOT NULL;--> statement-breakpoint
-- Hand-written below: drizzle-kit does not generate triggers. Do not
-- regenerate this migration after release; use a new one.
-- Whichever path writes an article, the minute job in
-- app/concepts/article-images.ts hears of its images here, so it reads only
-- due rows. A row that exists is made due even when the new text has no
-- images, so copies nothing shows any more are dropped.
CREATE TRIGGER source_articles_images_due AFTER INSERT ON source_articles
WHEN NEW.detected = 1 AND (
  (instr(NEW.markdown, '![') > 0 AND instr(NEW.markdown, '](http') > 0)
  OR EXISTS (SELECT 1 FROM source_article_images WHERE source_id = NEW.source_id))
BEGIN
  INSERT INTO source_article_images (source_id, user_id, due_at, updated_at)
  VALUES (NEW.source_id, NEW.user_id, unixepoch(), unixepoch())
  ON CONFLICT (source_id) DO UPDATE SET due_at = unixepoch(), attempts = 0;
END;
--> statement-breakpoint
-- Articles already saved with image URLs in their text, 21 on 2026-12-27.
INSERT INTO source_article_images (source_id, user_id, due_at, updated_at)
SELECT DISTINCT source_id, user_id, unixepoch(), unixepoch() FROM source_articles
 WHERE detected = 1 AND instr(markdown, '![') > 0 AND instr(markdown, '](http') > 0;
