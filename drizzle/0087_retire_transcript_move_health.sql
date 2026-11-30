-- valise:by-hand deletes the job_health row of transcript_move, a job removed in #53 (ADR-0022, amendment of 2026-11-30); left in place, jobAlerts reports it stale forever.
DELETE FROM job_health WHERE user_id = '' AND job = 'transcript_move';
