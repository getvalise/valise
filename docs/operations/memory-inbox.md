# Memory review (retired)

The nightly memory review that wrote here is gone. It covered candidate
ranking, review groups and questions, upkeep summaries, lesson lines, the
weekly reflection and principle cards.

- It stopped sending model calls on 2026-11-29.
- Its code was removed on 2026-11-30, and its tables are dropped by a later
  by-hand migration. ADR-0025, "What is retired" and the amendment of
  2026-11-30.
- What replaced it: a capped core memory per project, write-time discipline
  on `save_memory`, and promotion of recurring memories into AGENTS.md and
  skills (ADR-0025).

## Dropping the tables (the owner's steps)

Migration 0082 drops the review's triggers and its twelve tables. It is
`-- valise:by-hand`, because it drops data, so the deploy will not apply it.
Do these in order, back to back, once step one (the code removal) serves:

1. **Export:** from a checkout of the step-two branch, run
   `node scripts/export-retired-review.mjs ~/valise-retired-review.json`.
   It is read-only and writes every row of the twelve tables, with mode
   0600. Keep the file, or copy it into the backups bucket. Snapshots taken
   before 0082 hold the same rows, but only until retention drops the
   last of them: 7 daily and 4 weekly snapshots are kept, about five weeks
   (ADR-0019).
2. **Migrate:** from the same checkout, run `npm run db:migrate:prod`. It
   applies 0082 only.
3. **Merge** the step-two pull request and watch it deploy. Until it
   serves, the scheduled backup refuses to run, because the database's
   migrations and the deployed code's differ. That costs at most one failed
   backup run if the steps are done back to back.

This page described the pipeline's operation. Read it in git history
before `todo:tdo_8b319d1b`: the last version is in the commit that
replaced it with this note.
