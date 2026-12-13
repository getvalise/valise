#!/usr/bin/env node
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "node:util";
import {
  accessToken,
  login,
  loginWithToken,
  logout,
  SignInNeeded,
} from "./auth.mjs";
import { configPath, readConfig } from "./config.mjs";
import {
  ARCHIVE_CLIENTS,
  CLIENTS,
  createSender,
  runImport,
} from "./import.mjs";
import {
  alive,
  install,
  LABEL,
  paths,
  readHeartbeat,
  uninstall,
  watchProgram,
} from "./service.mjs";
import { transcriptsApi } from "./sync.mjs";
import {
  bold,
  clearProgress,
  dim,
  done,
  failed,
  heading,
  notice,
  progress,
  todo,
} from "./ui.mjs";
import { VERSION } from "./version.mjs";
import { watchSessions } from "./watch.mjs";
import { runWriteCommand, WRITE_COMMANDS } from "./writes.mjs";

/**
 * valise: the Valise command line. `USAGE` is what `valise help`, `--help`
 * and `-h` print, whole or for one command.
 */
const USAGE = `valise: the Valise command line.

  valise                         where setup stands, and the next command
  valise login [--origin URL] [--write]
                                 sign this machine in, once. --write also asks for the scopes
                                 the todo, memory, bookmark and upload commands need
  valise login --token - [--origin URL]
                                 sign in without a browser: reads a token minted on the console's
                                 Connections page from stdin. It holds the scopes ticked there
  valise login --companion-name NAME --companion-scope SCOPES --companion-challenge S256
                                 the same consent also grants NAME (the Mac app); prints its code as JSON on stdout
  valise logout                  forget the sign-in
  valise install [--origin URL]  sign in if needed, send existing sessions, then watch for new ones at login (macOS)
  valise uninstall               stop watching
  valise import [--client claude-code|codex|opencode|antigravity]
                                 send every session once
  valise import --from DIR [--client claude-code|codex|antigravity|claude-ai|chatgpt]
                                 send the sessions in copies or exports that Valise does not hold yet
  valise watch [--log]           send sessions as they are written; what the login agent runs.
                                 --log appends output to the log file, for an agent that cannot name it
  valise status [--json]         the same facts as \`valise\`, tab-separated or as one JSON object, on stdout
  valise --version               print the CLI version
  valise otel-headers            {"Authorization":"Bearer …"} for Claude Code's otelHeadersHelper
  valise otel-env                the settings that send this machine's Claude Code telemetry to Valise
  valise hooks token             a live hooks:exec access token as JSON, for the plugin's hook runner

  These write through Valise's tools and print each result as JSON on stdout. They use
  VALISE_TOKEN (and VALISE_ORIGIN) when set, a token minted on Connections, which is how a
  machine without a browser signs in; otherwise the sign-in from \`valise login --write\`.
  --tag repeats. --body-file and --notes-file take - for stdin.

  valise todo add TITLE --project P [--body TEXT | --body-file FILE] [--tag T]
                                 file a to-do
  valise memory add [TITLE] (--body TEXT | --body-file FILE) --tag T [--type insight] [--project P]
                                 save one claim; TITLE defaults to the file's first # heading
  valise bookmark add URL [--title T] [--notes TEXT | --notes-file FILE] [--project P] [--tag T]
                                 save a bookmark
  valise upload FILE... [--project P] [--tag T] [--title T] [--description D]
                                 store files in the Library, one asset each
  valise call TOOL [JSON | -]    call any Valise tool with a JSON object of arguments`;

/** The usage lines for `name`, with their continuation lines; all of it when none match. */
function usageFor(name) {
  const lines = USAGE.split("\n");
  const picked = [];
  let taking = false;
  for (const line of lines) {
    if (/^ {2}valise\b/.test(line))
      taking = line.startsWith(`  valise ${name}`);
    else if (!/^ {3,}/.test(line)) taking = false;
    if (taking) picked.push(line);
  }
  return picked.length ? picked.join("\n") : USAGE;
}

const NAMES = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  "claude-ai": "Claude",
  chatgpt: "ChatGPT",
};

const [command, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = rest[i + 1];
  return value === undefined || value.startsWith("--") ? true : value;
};

/** The Mac app's half of a two-program sign-in, or null when not asked. */
function companionFlags() {
  const name = flag("companion-name");
  const scope = flag("companion-scope");
  const challenge = flag("companion-challenge");
  if (name === undefined && scope === undefined && challenge === undefined)
    return null;
  if (![name, scope, challenge].every((v) => typeof v === "string"))
    throw new Error(
      "--companion-name, --companion-scope and --companion-challenge go together, each with a value.",
    );
  return { name, scope, challenge };
}

async function signedIn() {
  const config = readConfig();
  await accessToken(config);
  // An import outlasts an access token. Each request asks for a live one;
  // concurrent requests share one refresh, because the server rotates the
  // refresh token and a second use of the old one would be refused.
  let refreshing = null;
  const token = () => {
    refreshing ??= accessToken(readConfig()).finally(() => {
      refreshing = null;
    });
    return refreshing;
  };
  const api = transcriptsApi(config.origin, token);
  return { config, api };
}

/** Send every session once, drawing progress, and print one line for the result. */
async function importWithProgress({
  config,
  api,
  clients = CLIENTS,
  archive = undefined,
}) {
  const sender = createSender({
    config,
    api,
    onlyNew: Boolean(archive),
    log: (line) => {
      clearProgress();
      console.error(dim(`    ${line}`));
    },
  });
  const report = await runImport({
    sender,
    clients,
    roots: archive ? { archive } : {},
    onProgress: (r, session) =>
      progress(
        `Sending existing sessions  ${r.done}/${r.found}  ${dim(`${NAMES[session.client]} · ${r.sent} sent · ${r.held + r.unchanged} already in Valise · ${r.failed} failed`)}`,
        { final: r.done === r.found },
      ),
  });
  clearProgress();
  const summary = `${report.found} found: ${report.sent} sent, ${report.held + report.unchanged} already in Valise, ${report.empty} empty`;
  if (report.failed)
    failed(
      `Sent existing sessions; ${report.failed} failed and ${archive ? "are sent if you run the same import again" : "are retried by the watcher"}`,
      summary,
    );
  else done("Sent existing sessions", summary);
  return report;
}

async function main() {
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(`valise ${VERSION}`);
    return;
  }
  // Help never runs the command it names: `valise login --help` once signed in.
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(rest[0] ? usageFor(rest[0]) : USAGE);
    return;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(usageFor(command));
    return;
  }
  switch (command) {
    case undefined:
      await setupChecklist();
      break;
    case "login": {
      const token = flag("token");
      if (token !== undefined) {
        // stdin only: a token in argv lands in shell history and `ps`.
        if (token !== "-")
          throw new Error(
            "--token reads the token from stdin: pipe it in and pass --token -.",
          );
        if (process.stdin.isTTY)
          console.error("Paste the token, then press Enter and Ctrl-D:");
        const result = await loginWithToken({
          origin: flag("origin"),
          token: readFileSync(0, "utf8"),
        });
        done(
          `Signed in with a token as device "${result.device}"`,
          result.file,
        );
        console.error(`\n  Next: ${bold("valise install")}\n`);
        break;
      }
      const companion = companionFlags();
      const result = await login({
        origin: flag("origin"),
        companion,
        write: Boolean(flag("write")),
      });
      done(`Signed in as device "${result.device}"`, result.file);
      if (result.companion) {
        console.log(JSON.stringify(result.companion));
        break;
      }
      console.error(`\n  Next: ${bold("valise install")}\n`);
      break;
    }
    case "logout":
      console.error(
        `Signed out. ${await logout()} keeps the rest of the config.`,
      );
      break;
    case "import": {
      const client = flag("client");
      const from = flag("from");
      if (from === true) throw new Error("--from needs a directory.");
      const known = from ? ARCHIVE_CLIENTS : CLIENTS;
      if (client && !known.includes(client))
        throw new Error(`--client is one of ${known.join(", ")}.`);
      heading(
        from
          ? `Sending sessions from ${from} to Valise`
          : "Sending sessions to Valise",
      );
      await importWithProgress({
        ...(await signedIn()),
        clients: client ? [client] : known,
        archive: from,
      });
      break;
    }
    case "watch": {
      if (flag("log")) appendOutputTo(paths().log);
      // A watcher that exits on a lapsed sign-in would restart every 10 s
      // under launchd; it keeps watching and its passes retry instead.
      const config = readConfig();
      // The reason Valise refused the sign-in, null when the refresh worked,
      // or undefined when it failed for another reason, such as no network,
      // which says nothing about the sign-in.
      const refresh = () =>
        accessToken(readConfig()).then(
          () => null,
          (error) => {
            console.error(`valise: ${error.message}`);
            return error instanceof SignInNeeded ? error.reason : undefined;
          },
        );
      const api = transcriptsApi(
        config.origin,
        () => readConfig().auth?.access_token ?? "",
      );
      const watcher = watchSessions({
        sender: createSender({ config, api }),
        signInError: (await refresh()) ?? null,
      });
      setInterval(
        async () => watcher.signIn(await refresh()),
        15 * 60 * 1000,
      ).unref();
      break;
    }
    case "install": {
      heading("Setting up transcript capture");
      const { config, api } = await signedIn().catch(async (error) => {
        if (!(error instanceof SignInNeeded)) throw error;
        todo(error.reason, "opening the sign-in page");
        await login({ origin: flag("origin") });
        return signedIn();
      });
      done("Signed in", `${config.origin} as device "${config.device}"`);
      await importWithProgress({ config, api });
      const result = await install({
        // import.meta is empty in the packaged binary, which is its own program.
        program: watchProgram({
          entry: () => realpathSync(fileURLToPath(import.meta.url)),
        }),
        step: done,
      });
      notice([
        "Every Claude Code, Codex, OpenCode and Antigravity session on this machine now goes to Valise,",
        "in any directory: your messages, assistant text, thinking, system prompts,",
        "tool names and tool errors. Successful tool output stays on this machine.",
        `Stop with ${bold("valise uninstall")}. Log: ${result.log}`,
      ]);
      break;
    }
    case "uninstall":
      heading("Stopping transcript capture");
      uninstall({ step: done });
      console.error(dim("\n  Sessions already sent stay in Valise.\n"));
      break;
    case "status": {
      const s = facts();
      if (flag("json")) {
        console.log(JSON.stringify(statusJson(s)));
        break;
      }
      console.log(
        [
          ["version", VERSION],
          ["origin", s.config.origin],
          ["device", s.config.device],
          ["config", configPath()],
          [
            "signed in",
            s.config.auth
              ? s.config.auth.kind === "token"
                ? "yes, with a token"
                : "yes"
              : "no",
          ],
          ["sessions sent", s.sent],
          ["login agent", s.installed ? LABEL : "not installed"],
          ["watcher", s.running ? `running, pid ${s.beat.pid}` : "not running"],
          [
            "last sent",
            s.beat?.last_sent_at
              ? new Date(s.beat.last_sent_at).toISOString()
              : "never",
          ],
        ]
          .map((row) => row.join("\t"))
          .join("\n"),
      );
      break;
    }
    case "otel-headers": {
      // Claude Code runs this at startup and every 29 minutes; it must print
      // one JSON object of string headers and nothing else on stdout.
      const token = await accessToken();
      process.stdout.write(
        `${JSON.stringify({ Authorization: `Bearer ${token}` })}\n`,
      );
      break;
    }
    case "otel-env": {
      const base = readConfig().origin.replace(/\/+$/, "");
      const env = {
        CLAUDE_CODE_ENABLE_TELEMETRY: "1",
        OTEL_METRICS_EXPORTER: "otlp",
        OTEL_LOGS_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
        OTEL_EXPORTER_OTLP_ENDPOINT: `${base}/mcp/otlp`,
      };
      process.stdout.write(
        `${JSON.stringify({ otelHeadersHelper: "valise otel-headers", env }, null, 2)}\n`,
      );
      break;
    }
    case "hooks": {
      if (rest[0] !== "token") throw new Error("usage: valise hooks token");
      // The plugin's hook runner asks here, so OAuth refresh stays in one
      // program (ADR-0023, "Credentials on each kind of machine").
      const config = readConfig();
      const token = await accessToken(config);
      // A minted token's scopes are not known here; the manifest's 403 says.
      if (
        config.auth?.kind !== "token" &&
        !String(config.auth?.scope ?? "")
          .split(" ")
          .includes("hooks:exec")
      )
        throw new SignInNeeded("This machine's sign-in predates hooks:exec");
      console.log(
        JSON.stringify({
          origin: config.origin,
          device: config.device,
          access_token: token,
          expires_at: config.auth.expires_at,
        }),
      );
      break;
    }
    default:
      if (WRITE_COMMANDS.includes(command)) {
        await runWriteCommand(command, rest);
        break;
      }
      console.error(USAGE);
      process.exit(1);
  }
}

function facts() {
  const config = readConfig();
  const beat = readHeartbeat();
  let sent = 0;
  try {
    sent = createSender({ config, api: null }).count();
  } catch {}
  return {
    config,
    beat,
    sent,
    installed: existsSync(paths().plist),
    running: Boolean(beat?.pid && alive(beat.pid)),
  };
}

/**
 * Send console output to `file`, appended. The Mac app's login agent is a
 * plist inside the app bundle, which cannot name a path under the person's
 * home, so the watcher opens its own log (ADR-0027).
 */
function appendOutputTo(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const out = createWriteStream(file, { flags: "a" });
  const write = (...args) => out.write(`${format(...args)}\n`);
  console.log = write;
  console.error = write;
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/**
 * The machine's setup as one object, for a program rather than a person: the
 * Mac app reads it (ADR-0027). Local files only; no network. A key once
 * shipped keeps its name and meaning.
 */
function statusJson(s) {
  const beat = s.beat ?? {};
  return {
    version: VERSION,
    origin: s.config.origin,
    device: s.config.device,
    config: configPath(),
    signed_in: Boolean(s.config.auth),
    sign_in: s.config.auth ? (s.config.auth.kind ?? "oauth") : null,
    scope: s.config.auth?.scope ?? null,
    sessions_sent: s.sent,
    agent: {
      label: LABEL,
      installed: s.installed,
      plist: paths().plist,
    },
    watcher: {
      running: s.running,
      pid: s.running ? beat.pid : null,
      started_at: iso(beat.started_at),
      last_pass_at: iso(beat.last_pass_at),
      last_sent_at: iso(beat.last_sent_at),
      last_error: beat.last_error ?? null,
      sign_in_error: beat.sign_in_error ?? null,
    },
    log: paths().log,
  };
}

function ago(ms) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 120) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

/** Each setup step, done or not, and the command that does the next one. */
async function setupChecklist() {
  const s = facts();
  heading("Valise transcript capture on this machine");
  const steps = [
    [
      Boolean(s.config.auth),
      "Signed in",
      s.config.auth ? s.config.origin : "valise login",
    ],
    [
      s.sent > 0,
      "Existing sessions sent",
      s.sent ? `${s.sent} sessions` : "valise install",
    ],
    [
      s.installed,
      "Watcher starts at login",
      s.installed ? LABEL : "valise install",
    ],
  ];
  for (const [ok, label, detail] of steps) (ok ? done : todo)(label, detail);
  if (s.installed) {
    if (s.running)
      done(
        "Watcher running",
        `pid ${s.beat.pid} · last sent ${s.beat.last_sent_at ? ago(s.beat.last_sent_at) : "nothing new yet"}`,
      );
    else
      failed("Watcher not running; sessions wait until it does", paths().log);
  }
  if (s.running && s.beat.sign_in_error)
    failed(
      `${s.beat.sign_in_error}; sessions wait until you sign in again`,
      "valise login",
    );
  const next = steps.find(([ok]) => !ok);
  console.error(next ? `\n  Next: ${bold(next[2])}\n` : "");
}

// No top-level await: a Node single-executable runs its entry as CommonJS,
// so the entry has to bundle that way (ADR-0027).
// Called last, so every declaration above is initialized.
main().catch((error) => {
  clearProgress();
  console.error(`valise: ${error.message}`);
  process.exit(1);
});
