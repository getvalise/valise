// Valise's standard transcript upload hook (ADR-0023, amendment of
// 2026-11-30): sends the session's transcript to Valise from a cloud VM,
// which is discarded with everything on it.
//
// The Valise hook runner runs this detached, with the Stop or SessionEnd
// payload on stdin: every 10 turns on Stop, and once more on SessionEnd
// when a clean exit fires it. It distils the transcript and sends it with
// the Valise CLI's own distiller and resume handshake, bundled in, so a
// repeat sends only the turns Valise does not hold (ADR-0022).
//
// It acts only where VALISE_TOKEN is set (a console-minted bearer with
// transcripts:write), which is a cloud VM. On a laptop `valise watch`
// sends sessions, so this returns at once. It prints nothing; what it sent
// goes to $VALISE_HOOK_REPORT.

import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { distillClaudeCode } from "../../../clients/valise-cli/distill.mjs";
import { repoName } from "../../../clients/valise-cli/import.mjs";
import {
  pushTurns,
  transcriptsApi,
} from "../../../clients/valise-cli/sync.mjs";

const DEFAULT_ORIGIN = "https://app.valise.run";

function sent(count) {
  return `${count} new ${count === 1 ? "turn" : "turns"}`;
}

function report(fields) {
  const file = process.env.VALISE_HOOK_REPORT;
  if (file) writeFileSync(file, JSON.stringify(fields));
}

async function main() {
  const token = process.env.VALISE_TOKEN;
  // A laptop: the CLI's watcher sends this session.
  if (!token) return 0;
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  if (!payload.transcript_path) return 0;
  const lines = readFileSync(payload.transcript_path, "utf8").split("\n");
  const distilled = distillClaudeCode(lines);
  const sessionId = distilled.sessionId ?? payload.session_id;
  if (!sessionId || distilled.turns.length === 0) return 0;
  const cwd = distilled.cwd ?? payload.cwd ?? null;
  const api = transcriptsApi(
    process.env.VALISE_ORIGIN || DEFAULT_ORIGIN,
    token,
  );
  const result = await pushTurns(
    api,
    {
      client: "claude-code",
      device: process.env.VALISE_DEVICE || hostname(),
      session_id: sessionId,
      cwd,
      git_branch: distilled.gitBranch ?? null,
      project: cwd ? repoName(cwd) : null,
      model: distilled.model ?? null,
    },
    distilled.turns,
  );
  const total = distilled.turns.length;
  report({
    result: result.skipped
      ? `held already (${total} turns in Valise)`
      : `${sent(result.body?.appended ?? 0)} sent (${total} in Valise)`,
  });
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`transcript upload failed: ${error.message}\n`);
    process.exitCode = 1;
  },
);
