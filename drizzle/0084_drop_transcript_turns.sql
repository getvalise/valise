-- valise:by-hand drops transcript_turns and its index transcripts_unmoved: every session's turns are its R2 log, copied to the backups bucket (ADR-0022, amendment of 2026-11-30).
DROP TABLE `transcript_turns`;--> statement-breakpoint
DROP INDEX `transcripts_unmoved`;
