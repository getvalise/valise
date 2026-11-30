-- valise:by-hand folds production's Pages data into the 2026-11-30 model: links the Notion snapshot to its bookmark, folds two supersede chains into versions of their newest file and deletes the five older asset rows (their bytes stay as versions), deletes the 53 captured font files, and deletes the three private page rows (owner decisions of 2026-11-30, todo:tdo_fda5478e-c2ff-4e7b-815b-261c0eb66b6d, ADR-0026 amendment of 2026-11-30)
-- Every statement names production's ids and is guarded on the rows it expects, so a database without them (local, tests) changes nothing.
-- Font objects are deleted before their asset rows, which still name them, inside defer_foreign_keys; commit finds the count back at zero. Their R2 bytes go with the nightly sweep's step 4, which deletes keys no objects row names.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
-- 1. The Notion snapshot, asset:ast_90153aaf-97da-4817-8506-ac6555e7bbcd, becomes revision 2 of its bookmark.
INSERT INTO source_revisions (revision_id, source_id, revision, kind, title, url, notes, project, tags_json, authors_json, source_agent, source_client, source_session, published_at, created_at)
SELECT 'srv_6a0f3c8e-2d41-4b7a-9e15-0c3f5d7a9b21', s.source_id, s.revision + 1, s.kind, s.title, s.url, s.notes, s.project, s.tags_json, s.authors_json, 'valise-migration-0086', 'migration', NULL, s.published_at, unixepoch()
  FROM sources s
 WHERE s.source_id = 'src_0cdf2011-a819-4d2b-bf1d-f322a96917d5'
   AND EXISTS (SELECT 1 FROM assets WHERE asset_id = 'ast_90153aaf-97da-4817-8506-ac6555e7bbcd' AND user_id = s.user_id AND state = 'ready')
   AND NOT EXISTS (SELECT 1 FROM source_revision_assets WHERE asset_id = 'ast_90153aaf-97da-4817-8506-ac6555e7bbcd');--> statement-breakpoint
INSERT INTO source_revision_assets (source_id, revision, asset_id, position)
SELECT r.source_id, r.revision + 1, r.asset_id, r.position
  FROM source_revision_assets r JOIN sources s ON s.source_id = r.source_id AND s.revision = r.revision
 WHERE r.source_id = 'src_0cdf2011-a819-4d2b-bf1d-f322a96917d5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_6a0f3c8e-2d41-4b7a-9e15-0c3f5d7a9b21');--> statement-breakpoint
INSERT INTO source_revision_assets (source_id, revision, asset_id, position)
SELECT s.source_id, s.revision + 1, 'ast_90153aaf-97da-4817-8506-ac6555e7bbcd',
       COALESCE((SELECT MAX(position) + 1 FROM source_revision_assets WHERE source_id = s.source_id AND revision = s.revision), 0)
  FROM sources s
 WHERE s.source_id = 'src_0cdf2011-a819-4d2b-bf1d-f322a96917d5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_6a0f3c8e-2d41-4b7a-9e15-0c3f5d7a9b21' AND revision = s.revision + 1);--> statement-breakpoint
UPDATE sources SET revision = revision + 1, updated_at = unixepoch()
 WHERE source_id = 'src_0cdf2011-a819-4d2b-bf1d-f322a96917d5'
   AND EXISTS (SELECT 1 FROM source_revisions WHERE revision_id = 'srv_6a0f3c8e-2d41-4b7a-9e15-0c3f5d7a9b21' AND revision = sources.revision + 1);--> statement-breakpoint
-- 2. The two supersede chains. The newest file's own bytes become its last version; each older file's bytes become an earlier one, in upload order, its title less the "Superseded" marking as the version's note.
CREATE TABLE fold_0086 (old_id text PRIMARY KEY NOT NULL, head_id text NOT NULL, version integer NOT NULL);--> statement-breakpoint
INSERT INTO fold_0086 (old_id, head_id, version) VALUES
  ('ast_7e81b2c4-cf64-4ab2-924e-fa526883ffbc', 'ast_97118d1a-fcd2-433d-a170-e93fa735313d', 1),
  ('ast_0a5c2bdb-9b45-479f-afff-d5a0fc21f0f0', 'ast_97118d1a-fcd2-433d-a170-e93fa735313d', 2),
  ('ast_7fb61e76-6814-41ba-8948-ac3ab80c8497', 'ast_97118d1a-fcd2-433d-a170-e93fa735313d', 3),
  ('ast_a3d25a90-d64f-4dcf-ae28-e2fab1e428ed', 'ast_63f5f9c9-2c24-40e8-8449-26950abad4f8', 1),
  ('ast_c986341c-4a18-498e-bcbc-58b05cf19903', 'ast_63f5f9c9-2c24-40e8-8449-26950abad4f8', 2);--> statement-breakpoint
-- A chain folds only whole: every file in it ready, one owner, the head still on its first version.
DELETE FROM fold_0086 WHERE head_id IN (
  SELECT f.head_id FROM fold_0086 f
    LEFT JOIN assets o ON o.asset_id = f.old_id AND o.state = 'ready' AND o.content_type = 'text/html'
    LEFT JOIN assets h ON h.asset_id = f.head_id AND h.state = 'ready' AND h.content_type = 'text/html'
   WHERE o.asset_id IS NULL OR h.asset_id IS NULL OR o.user_id <> h.user_id
      OR (SELECT COUNT(*) FROM asset_versions v WHERE v.asset_id = f.head_id) <> 1
      OR EXISTS (SELECT 1 FROM source_revision_assets r WHERE r.asset_id = f.old_id));--> statement-breakpoint
UPDATE asset_versions SET version = 1 + (SELECT MAX(version) FROM fold_0086 f WHERE f.head_id = asset_versions.asset_id)
 WHERE version = 1 AND asset_id IN (SELECT head_id FROM fold_0086);--> statement-breakpoint
INSERT INTO asset_versions (asset_id, version, object_id, file_name, note, source_agent, source_client, source_session, created_at)
SELECT f.head_id, f.version, o.object_id, o.file_name,
       CASE WHEN instr(trim(replace(replace(o.title, 'Superseded: ', ''), ' (superseded)', '')), ' (use asset:') > 0
            THEN substr(trim(replace(o.title, 'Superseded: ', '')), 1, instr(trim(replace(o.title, 'Superseded: ', '')), ' (use asset:') - 1)
            ELSE trim(replace(replace(o.title, 'Superseded: ', ''), ' (superseded)', '')) END,
       o.source_agent, o.source_client, o.source_session, COALESCE(o.finalized_at, o.created_at)
  FROM fold_0086 f JOIN assets o ON o.asset_id = f.old_id;--> statement-breakpoint
DELETE FROM search_docs WHERE concept = 'asset' AND concept_id IN (SELECT old_id FROM fold_0086);--> statement-breakpoint
DELETE FROM library_use_events WHERE concept = 'asset' AND concept_id IN (SELECT old_id FROM fold_0086);--> statement-breakpoint
DELETE FROM library_ratings WHERE concept = 'asset' AND concept_id IN (SELECT old_id FROM fold_0086);--> statement-breakpoint
-- Their page rows, folder entries, processing and version-1 rows go by cascade; their objects stay, named by the head's versions.
DELETE FROM assets WHERE asset_id IN (SELECT old_id FROM fold_0086);--> statement-breakpoint
DROP TABLE fold_0086;--> statement-breakpoint
-- 3. The captured fonts in the Notion snapshot's folder.
CREATE TABLE fonts_0086 (asset_id text PRIMARY KEY NOT NULL, object_id text);--> statement-breakpoint
INSERT INTO fonts_0086 (asset_id, object_id)
SELECT a.asset_id, a.object_id
  FROM asset_folder_files m JOIN assets a ON a.asset_id = m.asset_id
 WHERE m.folder_id = 'ast_90153aaf-97da-4817-8506-ac6555e7bbcd' AND a.content_type LIKE 'font/%'
   AND NOT EXISTS (SELECT 1 FROM source_revision_assets r WHERE r.asset_id = a.asset_id)
   AND NOT EXISTS (SELECT 1 FROM todo_attachments t WHERE t.object_id = a.object_id)
   AND NOT EXISTS (SELECT 1 FROM memory_attachments t WHERE t.object_id = a.object_id);--> statement-breakpoint
DELETE FROM search_docs WHERE concept = 'asset' AND concept_id IN (SELECT asset_id FROM fonts_0086);--> statement-breakpoint
DELETE FROM library_use_events WHERE concept = 'asset' AND concept_id IN (SELECT asset_id FROM fonts_0086);--> statement-breakpoint
DELETE FROM library_ratings WHERE concept = 'asset' AND concept_id IN (SELECT asset_id FROM fonts_0086);--> statement-breakpoint
DELETE FROM assets WHERE asset_id IN (SELECT asset_id FROM fonts_0086);--> statement-breakpoint
DELETE FROM objects WHERE object_id IN (SELECT object_id FROM fonts_0086)
   AND NOT EXISTS (SELECT 1 FROM asset_versions v WHERE v.object_id = objects.object_id);--> statement-breakpoint
DROP TABLE fonts_0086;--> statement-breakpoint
-- 4. Page rows the old Off/Private/Public control wrote as private; the code since 2026-11-30 reads them as unshared.
DELETE FROM pages WHERE visibility = 'private';
