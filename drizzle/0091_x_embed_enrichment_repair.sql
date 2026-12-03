-- valise:by-hand deletes the one enrichment of each of the 8 X bookmarks whose embed article 0090 deleted (ADR-0015, amendment of 2026-12-03). That enrichment still names article revision 1 and published passages cut from the embed's text, and the drain counts it as current because no detected article outranks it, so 0090's due flag was cleared without a new attempt. Deleting it makes each source waiting again (its delete trigger sets enrichment_due_at = 0); the drain then summarises the notes, removes the passage search rows and invalidates their vectors, and asks X for nothing because the notes hold the post. Owner go-ahead 2026-12-03.
-- Guarded on production's ids and on the article being gone, so a local or test database is unchanged by it.
DELETE FROM source_enrichments
 WHERE article_revision = 1
   AND source_id IN (
  'src_a6537275-eea1-4753-ab72-1e616a24f83e',
  'src_90566910-5346-41df-bd81-f312da4621f1',
  'src_37b37f0c-37e4-49b6-8a75-252121631c82',
  'src_8d6877bf-198c-425e-974b-ed1f8e95916f',
  'src_b1aae030-9a4d-429c-a0fb-7c7134dbdf82',
  'src_954cb1ec-3bbb-4475-8ff2-4abe185d6a25',
  'src_ec118dc0-3f13-44b7-b302-47b991212dfb',
  'src_1bb6fdd2-9124-44ed-828f-73eb37268065')
   AND NOT EXISTS (SELECT 1 FROM source_articles a WHERE a.source_id = source_enrichments.source_id);
