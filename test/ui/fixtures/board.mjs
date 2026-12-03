/*
 * A board's worth of to-dos at the volume and shape production has
 * (2026-11-29: 74 open in the busiest project, about 150 open across
 * projects, titles averaging 85 characters and up to 160, about three tags
 * each), as SQL for one Playwright worker's D1 or the dev store. Titles are
 * made up from parts; none is anyone's real to-do.
 *
 * The thread around them follows production's open to-dos on 2026-12-03
 * (178 open: 55 with updates or comments, at most 15 updates on one, 5 with
 * files). Those rows are derived from the index rather than the generator, so
 * the titles, tags and states a seed gave before stay the same.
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
  const updates = [];
  const comments = [];
  const objects = [];
  const attachments = [];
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
    const id = `${prefix}_${String(index).padStart(4, "0")}`;
    // About a third carry a thread, one to five updates long, the odd one
    // fifteen; one in eleven has a comment, one in thirty a file.
    const threaded =
      index % 3 === 1 ? (index % 47 === 1 ? 15 : (index % 5) + 1) : 0;
    for (let one = 0; one < threaded; one++) {
      updates.push(
        `(${[
          quote(`upd_${id}_${one}`),
          quote(id),
          quote("progress"),
          quote("agent-session"),
          quote(`Step ${one + 1}: read the code and wrote down what changes.`),
          created + 60 * (one + 1),
        ].join(", ")})`,
      );
    }
    if (index % 11 === 5) {
      comments.push(
        `(${[
          quote(`cmt_${id}`),
          quote(id),
          quote("owner"),
          quote("web"),
          quote("Does this need the staging restore first?"),
          created + 30,
        ].join(", ")})`,
      );
    }
    if (index % 30 === 7) {
      const object = `obj_${id}`;
      objects.push(
        `(${[
          quote(object),
          quote(userId),
          quote(`u/${userId}/objects/${object}`),
          quote("screenshot.png"),
          quote("image/png"),
          1024,
          quote("0".repeat(64)),
          created,
        ].join(", ")})`,
      );
      attachments.push(`(${[quote(id), quote(object), created].join(", ")})`);
    }
    rows.push(
      `(${[
        quote(id),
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
  const statements = [
    `INSERT INTO todos (todo_id, user_id, title, body, project, tags_json,
    state, lease_holder, lease_expires_at, blocked_on, source_agent,
    source_session_name, created_at, updated_at, completed_at)
  VALUES ${rows.join(",\n")};`,
  ];
  if (updates.length)
    statements.push(`INSERT INTO todo_updates (update_id, todo_id, kind, author,
    body, created_at) VALUES ${updates.join(",\n")};`);
  if (comments.length)
    statements.push(`INSERT INTO todo_comments (comment_id, todo_id, author,
    source_client, body, created_at) VALUES ${comments.join(",\n")};`);
  if (objects.length)
    statements.push(
      `INSERT INTO objects (object_id, user_id, r2_key, name, content_type,
    size, sha256, created_at) VALUES ${objects.join(",\n")};`,
      `INSERT INTO todo_attachments (todo_id, object_id, created_at)
    VALUES ${attachments.join(",\n")};`,
    );
  return statements.join("\n");
}
