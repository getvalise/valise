# Memory baseline, 2026-11-29

The measures ADR-0025 takes before the core memory ships, so the core,
write-time discipline and promotion can be judged against them. Read from
production on 2026-11-29 with `scripts/prod-read.mjs`, one `SELECT` each.
Numbers only: no memory, transcript or brief content is recorded here. The
same queries run again 30 days after the core ships; ADR-0025 says what the
result decides.

The window is the 30 days before the query. `mcp_calls.at` is in
milliseconds, `transcript_turns.at` in seconds.

## Brief size

`get_brief` over the window: 162 successful calls, 60 of them the compaction
hook (`hook: "SessionStart"`, worktree claims only). Over the other 102:

| `mcp_calls.result_bytes` | Bytes |
| --- | --- |
| p50 | 16,369 |
| p90 | 19,769 |
| max | 30,973 |
| latest, `project: "valise"` | 17,552 |
| latest, unscoped | 19,856 |

`result_bytes` counts a result twice, as the text block and as
`structuredContent` (ADR-0003, 2026-11-15), and Claude Code shows the model
only `structuredContent`, so a session reads about half: p50 about 8.2 KB. No
section of today's brief carries a core memory. The rendered brief
(`renderStartupBrief`) is bounded at 7,800 characters by construction and has
no production read path an agent may use, so it is not measured.

```sql
SELECT result_bytes FROM mcp_calls
 WHERE tool = 'get_brief' AND outcome = 'ok' AND at >= :since_ms
   AND args_json NOT LIKE '%SessionStart%'
 ORDER BY result_bytes;
```

## Corrections on something already saved

The count ADR-0025 gates path 3 on: how often the owner corrects an agent on
something Valise already held.

1. Candidates. Human turns in the window, shorter than 600 characters, not a
   session's first human turn (a lane's brief or a pasted prompt), whose
   lowercased text starts with `no,`, `no ` or `nope`, or contains one of `i
   told you`, `i already`, `we already`, `as i said`, `i said `, `again?`, `we
   decided`, `you should know`, `remember`, `that's wrong`, `not what i`,
   `stop `, `don't `, `never ` or `wrong`. 194 turns.
2. Owner-typed. Turns starting with `Stop hook feedback`, `<hook_prompt`,
   `<task-notification`, `<command` or `Caveat` are dropped as automated. 61
   turns in 46 sessions.
3. Corrections. A turn counts when the owner rejects or corrects the agent's
   action, claim or assumption. Questions, new instructions and bug reports
   that do not say the agent got something wrong are not corrections. 14.
4. On prior knowledge. Of those, the turns where the owner refers to something
   known before this exchange: "remember", "we already have", "worked in
   another session", "I've seen this pattern a few times". 7.
5. Already saved. Of those, the turns whose subject a Valise search finds in a
   live memory or in text Valise injects into every session (server
   instructions, hook text). 4: two in memories, two in injected writing
   rules.

| Measure | Count |
| --- | --- |
| Sessions with a human turn | 1,276 |
| Human turns | 3,094 |
| Owner-typed candidates | 61 |
| Corrections | 14 |
| Corrections on prior knowledge | 7 |
| Corrections on something already saved | 4 |

The phrase filter bounds recall: a correction worded without those phrases is
not counted, so these are lower bounds. Steps 3 to 5 are a reading, by the
agent that took this baseline; the re-measure applies the same rules to the
same query. Most sessions in the window are agent lanes whose human turns are
a coordinator's messages, so the session count is not the number of
conversations the owner had.

```sql
SELECT u.transcript_id, u.position, substr(u.text, 1, 400) AS text
  FROM transcript_turns u
 WHERE u.kind = 'human' AND u.at >= :since_s AND length(u.text) < 600
   AND u.position > (SELECT MIN(position) FROM transcript_turns f
                      WHERE f.transcript_id = u.transcript_id AND f.kind = 'human')
   AND (lower(u.text) LIKE 'no,%' OR lower(u.text) LIKE 'no %' OR ...);
```

The full `LIKE` list is step 1's phrases, each as `lower(u.text) LIKE
'%<phrase>%'` except the three prefix forms.

## Use

| Measure, over the window | Count |
| --- | --- |
| `save_memory` calls, ok | 190 |
| `fetch` calls on a `memory:` id, ok | 135 |
| Distinct memories fetched | 89 |
| PostToolUseFailure recall searches | 250 |
| Live memories | 417 |
| Live memories by `valise:memory-upkeep` | 65 |

ADR-0025's Context gives 201, 137 and 92 for the first three, read by the
memory plan earlier the same day over a window ending a few hours before.

```sql
SELECT SUM(tool = 'save_memory' AND outcome = 'ok') AS saves,
       SUM(tool = 'fetch' AND outcome = 'ok'
           AND json_extract(args_json, '$.id') LIKE 'memory:%') AS memory_fetches,
       COUNT(DISTINCT CASE WHEN tool = 'fetch' AND outcome = 'ok'
           AND json_extract(args_json, '$.id') LIKE 'memory:%'
           THEN json_extract(args_json, '$.id') END) AS distinct_fetched
  FROM mcp_calls WHERE at >= :since_ms;
```
