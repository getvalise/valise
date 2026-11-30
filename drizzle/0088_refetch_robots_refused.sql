-- valise:by-hand makes due again every live source robots.txt refused and not attempted since the owner's decision of 2026-11-30 (ROBOTS_DROPPED_AT, 1796036893), so the drain fetches it once more now that Valise no longer asks robots.txt for a page a person saved (ADR-0015, amendment of 2026-11-30); run it after the code from #62 is live.
UPDATE sources SET enrichment_due_at = 0
 WHERE archived_at IS NULL
   AND EXISTS (SELECT 1 FROM source_enrichments r
         WHERE r.source_id = sources.source_id AND r.user_id = sources.user_id
           AND r.fetch_status = 'robots_disallowed')
   AND NOT EXISTS (SELECT 1 FROM source_enrichments r
         WHERE r.source_id = sources.source_id AND r.user_id = sources.user_id
           AND r.created_at >= 1796036893)
   -- An X post whose notes hold it is never fetched; a rerun would only repeat its tags.
   AND NOT (notes != '' AND (url LIKE 'https://x.com/%/status/%'
     OR url LIKE 'https://www.x.com/%/status/%'
     OR url LIKE 'https://twitter.com/%/status/%'
     OR url LIKE 'https://mobile.twitter.com/%/status/%'));
