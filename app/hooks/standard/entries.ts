import type { ProposeRunnableInput } from "~/concepts/hook-runnables";
import script from "./handoff.mjs?raw";
import uploadScript from "./transcript-upload.mjs?raw";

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

/**
 * Transcript upload from a cloud VM (amendment of 2026-11-30): every 10
 * turns on Stop, and once more on SessionEnd. Both run the bundled
 * `transcript-upload.mjs`, which does nothing where VALISE_TOKEN is unset.
 */
const UPLOAD_COMMON = {
  argv: ["node", "./transcript-upload.mjs"],
  outputs: [],
  timeout_seconds: 120,
  daily_cap_usd: 0,
  max_runs_per_day: 200,
  files: [{ path: "transcript-upload.mjs", content: uploadScript }],
} satisfies Partial<ProposeRunnableInput>;

export const STANDARD_TRANSCRIPT_UPLOAD: ProposeRunnableInput = {
  name: "transcript-upload",
  event: "Stop",
  gates: { every_turns: 10 },
  ...UPLOAD_COMMON,
};

export const STANDARD_TRANSCRIPT_UPLOAD_END: ProposeRunnableInput = {
  name: "transcript-upload-end",
  event: "SessionEnd",
  gates: {},
  ...UPLOAD_COMMON,
};

/** What /hooks offers to propose, one row per offer. */
export type StandardOffer = {
  key: string;
  label: string;
  description: string;
  entries: ProposeRunnableInput[];
  /** The entry whose review the proposal lands on. */
  lands: string;
};

export const STANDARD_OFFERS: StandardOffer[] = [
  {
    key: "handoff",
    label: "Propose the standard handoff hook",
    description:
      "Writes HANDOFF.md when a long session stops, with a small model, so the next session can pick up from it and git. On a cloud machine it sends the note to Valise for the next session's brief instead.",
    entries: [STANDARD_HANDOFF],
    lands: STANDARD_HANDOFF_NAME,
  },
  {
    key: "transcript-upload",
    label: "Propose the transcript upload hooks",
    description:
      "On a cloud machine, which is discarded, sends the session's transcript to Valise every 10 turns and once more when the session ends. On a laptop they do nothing; valise watch sends sessions there.",
    entries: [STANDARD_TRANSCRIPT_UPLOAD, STANDARD_TRANSCRIPT_UPLOAD_END],
    lands: STANDARD_TRANSCRIPT_UPLOAD.name,
  },
];
