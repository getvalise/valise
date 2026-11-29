import type { ProposeRunnableInput } from "~/concepts/hook-runnables";
import script from "./handoff.mjs?raw";

/**
 * The standard handoff entry (ADR-0023, amendment of 2026-11-30). The
 * console proposes it on request, as the console's own proposal; the owner
 * still reviews and approves it with a passkey. The file is `handoff.mjs`
 * beside this one, byte for byte.
 */
export const STANDARD_HANDOFF_NAME = "handoff";

export const STANDARD_HANDOFF: ProposeRunnableInput = {
  name: STANDARD_HANDOFF_NAME,
  event: "Stop",
  argv: ["node", "./handoff.mjs"],
  gates: {
    min_context_tokens: 120_000,
    changed_since_last_run: true,
    git_repo_only: true,
  },
  outputs: ["HANDOFF.md"],
  timeout_seconds: 300,
  daily_cap_usd: 0.5,
  max_runs_per_day: 20,
  files: [{ path: "handoff.mjs", content: script }],
};
