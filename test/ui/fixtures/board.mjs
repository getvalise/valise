/*
 * A board's worth of to-dos at the volume and shape production has
 * (2026-11-29: 74 open in the busiest project, about 150 open across
 * projects, titles averaging 85 characters and up to 160, about three tags
 * each), as SQL for one Playwright worker's D1 or the dev store. Titles are
 * made up from parts; none is anyone's real to-do.
 */

const VERBS = [
  "Fix",
  "Write",
  "Move",
  "Decide whether to keep",
  "Measure",
  "Replace",
  "Review",
  "Document",
  "Split",
  "Port",
];
const THINGS = [
  "the search ranking for short queries",
  "the backup restore drill",
  "the onboarding checklist's second step",
  "the release notes for the next deploy",
  "the attachment upload retry",
  "the memory review cost cap",
  "the transcript importer's session names",
  "the hook manifest's version check",
  "the library's thumbnail queue",
  "the OAuth consent copy",
  "the evals harness for tool choice",
  "the staging restore from last night's backup",
];
const TAILS = [
  "",
  " before the owner's review on Friday",
  " so the agent stops retrying the same call",
  ", with a test that fails on main first",
  " and record the numbers in the design doc",
  " once the migration has landed in production",
];
const PROJECTS = [
  ["valise", 0.55],
  ["motherduck-docs", 0.2],
  ["videoctl", 0.1],
  ["home", 0.08],
  ["blog", 0.07],
];
const LABELS = [
  "priority:1",
  "priority:2",
  "priority:3",
  "area:search",
  "area:console",
  "area:mcp",
  "docs",
  "duckdb",
  "auto:ok",
  "agent:research",
];
const COLUMNS = [
  [null, 0.45],
  ["column:today", 0.06],
  ["column:week", 0.14],
  ["column:sometime", 0.25],
  ["column:in-progress", 0.1],
];

/** A deterministic generator, so a failing run can be replayed. */
function random(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pick(next, weighted) {
  let roll = next();
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return weighted[weighted.length - 1][0];
}

const quote = (value) =>
  value === null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`;

/**
 * `open` open to-dos and `done` done ones for `userId`, ids prefixed with
 * `prefix` so a test finds its own. Projects get `suffix`, so a test's board
 * holds only its rows. Done ones were completed over the last 30 days, so
 * about half fall in the board's 14-day window.
 */
export function boardSeedSql({
  userId = "local",
  prefix = "tdo_board",
  suffix = "",
  open = 150,
  done = 24,
  seed = 7,
  now = Math.floor(Date.now() / 1000),
}) {
  const next = random(seed);
  const rows = [];
  for (let index = 0; index < open + done; index++) {
    const isDone = index >= open;
    const title = `${VERBS[Math.floor(next() * VERBS.length)]} ${
      THINGS[Math.floor(next() * THINGS.length)]
    }${TAILS[Math.floor(next() * TAILS.length)]}`;
    const project = `${pick(
      next,
      PROJECTS.map(([name, weight]) => [name, weight]),
    )}${suffix}`;
    const tags = [];
    const column = pick(next, COLUMNS);
    if (column) tags.push(column);
    const labelCount = Math.floor(next() * 4);
    for (let one = 0; one < labelCount; one++) {
      const label = LABELS[Math.floor(next() * LABELS.length)];
      if (!tags.includes(label)) tags.push(label);
    }
    const roll = next();
    const state = isDone
      ? "done"
      : roll < 0.06
        ? "blocked"
        : roll < 0.14
          ? "claimed"
          : "pending";
    const body =
      next() < 0.3
        ? "Steps:\n\n- [x] read what it points at\n- [ ] make the change\n- [ ] record the evidence"
        : "What done looks like, and what has been ruled out.";
    const created = now - 86_400 * 60 + index * 600;
    const completed = isDone
      ? now - Math.floor(((index - open) / done) * 30 * 86_400) - 3600
      : null;
    rows.push(
      `(${[
        quote(`${prefix}_${String(index).padStart(4, "0")}`),
        quote(userId),
        quote(title),
        quote(body),
        quote(project),
        quote(JSON.stringify(tags)),
        quote(state),
        quote(state === "claimed" ? "agent-session" : null),
        state === "claimed" ? now + 3600 : "NULL",
        quote(state === "blocked" ? "the vendor's API key" : null),
        quote("seed"),
        quote(state === "claimed" ? "agent-session" : null),
        created,
        completed ?? created,
        completed ?? "NULL",
      ].join(", ")})`,
    );
  }
  return `INSERT INTO todos (todo_id, user_id, title, body, project, tags_json,
    state, lease_holder, lease_expires_at, blocked_on, source_agent,
    source_session_name, created_at, updated_at, completed_at)
  VALUES ${rows.join(",\n")};`;
}
