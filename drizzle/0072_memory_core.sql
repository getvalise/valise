CREATE UNIQUE INDEX `memories_one_live_core` ON `memories` (`user_id`, lower(coalesce(`project`, ''))) WHERE `memory_type` = 'core' AND `deleted_at` IS NULL;
