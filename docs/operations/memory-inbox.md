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

This page described the pipeline's operation. Read it in git history
before `todo:tdo_8b319d1b`: the last version is in the commit that
replaced it with this note.
