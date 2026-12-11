import type { ToolAnnotations } from "@modelcontextprotocol/server";

/**
 * Every tool's behaviour hints, set explicitly. Anthropic's connector review
 * requires a `title` and the applicable `readOnlyHint` or `destructiveHint`;
 * OpenAI's directory refuses a submission unless each tool sets
 * `readOnlyHint`, `destructiveHint` and `openWorldHint` to explicit booleans.
 * Clients also use them to decide what needs the user's confirmation.
 * ADR-0003, amendment of 2026-11-29.
 */
type Hints = Required<
  Pick<ToolAnnotations, "readOnlyHint" | "destructiveHint" | "openWorldHint">
>;

/** Reads the caller's own Valise and changes nothing. */
const READ: Hints = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
/** Adds a row, a version, a revision or a lease; nothing existing is lost. */
const ADD: Hints = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
/** Replaces or removes something the caller already had. */
const CHANGE: Hints = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};

export const TOOL_HINTS = {
  read_skill_file: READ,
  list_ready: READ,
  get_brief: READ,
  list_todos: READ,
  search: READ,
  list_skills: READ,
  get_skill: READ,
  fetch: READ,
  list_subjects: READ,
  list_memories: READ,
  list_hooks: READ,
  get_asset_download: READ,
  list_sources: READ,

  create_todo: ADD,
  // A lease and a state change; a done to-do reopens, and nothing is lost.
  claim_todo: ADD,
  complete_todo: ADD,
  comment_todo: ADD,
  comment_doc: ADD,
  // A body save replaces text, and archived: true takes a doc out of search.
  save_doc: CHANGE,
  save_memory: ADD,
  save_subject: ADD,
  // skill_versions is append-only: a publish is a new version.
  publish_skill: ADD,
  // Nothing runs until the owner approves the proposal in the console.
  propose_hook: ADD,
  // Downloads a file the client attached from the client's URL.
  upload_asset: { ...ADD, openWorldHint: true },
  // A new revision beside the old one, but it fetches the page and its images
  // from the open web.
  save_source: { ...ADD, openWorldHint: true },

  // Replaces refs, or releases the claim.
  update_todo: CHANGE,
  edit_todo_tags: CHANGE,
  // The previous wording stays in memory_revisions, but the current claim is
  // replaced.
  edit_memory: CHANGE,
  edit_subject: CHANGE,
  edit_hook: CHANGE,
  // Metadata and expiry; an expiry deletes the file when it passes. `page`
  // publishes an HTML file on the open web (ADR-0026).
  update_asset: { ...CHANGE, openWorldHint: true },
} as const satisfies Record<string, Hints>;

export type HintedTool = keyof typeof TOOL_HINTS;

/** A `skill_<name>` tool returns the skill's instructions and does nothing. */
export const SKILL_TOOL_HINTS: Hints = READ;

export function toolHints(name: HintedTool): Hints {
  return TOOL_HINTS[name];
}
