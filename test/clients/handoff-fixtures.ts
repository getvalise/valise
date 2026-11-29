import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The standard handoff entry's script and a stand-in for `claude -p`. */

export const HANDOFF_SCRIPT = path.resolve(
  __dirname,
  "../../app/hooks/standard/handoff.mjs",
);

/** A `claude` that records its call and answers per FAKE_CLAUDE. */
export function fakeClaude(dir: string): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, "claude");
  writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require("node:fs");
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), input, run: process.env.VALISE_HOOK_RUN }));
if (process.env.FAKE_CLAUDE === "fail") { process.stderr.write("API Error: overloaded"); process.exit(1); }
const body = process.env.FAKE_CLAUDE === "fenced" ? "\`\`\`markdown\\n# Handoff\\n\\nNext: npm test\\n\`\`\`" : "# Handoff\\n\\nBranch work, PR #40.\\n\\nNext: npm test";
process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: body, total_cost_usd: 0.0042 }));
`,
  );
  chmodSync(file, 0o755);
  return bin;
}

/** A Claude Code transcript with enough context to pass the gate. */
export function transcript(dir: string): string {
  const file = path.join(dir, "session.jsonl");
  const rows = [
    { type: "ai-title", aiTitle: "Port the handoff hook" },
    {
      type: "user",
      timestamp: "2026-11-30T09:00:00.000Z",
      message: { role: "user", content: "Port handoff-on-stop.sh to Valise." },
    },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Writing app/hooks/standard/handoff.mjs." },
          { type: "tool_use", name: "Bash", input: { command: "npm test" } },
        ],
        usage: {
          input_tokens: 2000,
          cache_read_input_tokens: 120_000,
          cache_creation_input_tokens: 3000,
        },
      },
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            is_error: true,
            content: "1 test failed: secret tool output",
          },
          { type: "tool_result", content: "SHOULD NOT APPEAR" },
        ],
      },
    },
    { type: "last-prompt", lastPrompt: "keep going" },
  ];
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  return file;
}
