-- valise:by-hand drops the retired nightly memory review's tables (ADR-0025, amendment of 2026-11-30; todo:tdo_8b319d1b). It must run after the code that stopped reading them serves (step one, #46), so the owner runs it with npm run db:migrate:prod and then merges. First export with scripts/export-retired-review.mjs, as docs/operations/memory-inbox.md says.
-- Its triggers on memories and memory_links insert into memory_review_pending, so they go first: with the table gone, every memory write would fail.
DROP TRIGGER IF EXISTS `memory_review_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `memory_review_change`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `memory_review_link_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `memory_review_link_change`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `memory_review_source_insert`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `memory_review_ranking_destination`;--> statement-breakpoint
-- Children before the groups they reference: D1 enforces foreign keys.
DROP TABLE `memory_review_events`;--> statement-breakpoint
DROP TABLE `memory_review_sources`;--> statement-breakpoint
DROP TABLE `memory_review_groups`;--> statement-breakpoint
DROP TABLE `memory_review_pending`;--> statement-breakpoint
DROP TABLE `memory_review_settings`;--> statement-breakpoint
DROP TABLE `memory_review_budgets`;--> statement-breakpoint
DROP TABLE `memory_review_ranking`;--> statement-breakpoint
DROP TABLE `memory_review_ranking_budgets`;--> statement-breakpoint
DROP TABLE `memory_review_cost_caps`;--> statement-breakpoint
DROP TABLE `memory_lessons`;--> statement-breakpoint
DROP TABLE `memory_reflections`;--> statement-breakpoint
DROP TABLE `memory_principles`;
