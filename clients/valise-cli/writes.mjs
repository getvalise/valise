import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { callTool, credentials, firstHeading, uploadFile } from "./tools.mjs";
import { dim, done, failed } from "./ui.mjs";

/**
 * `valise todo add`, `memory add`, `bookmark add`, `upload` and `call`. Each
 * prints the tool's result as JSON on stdout, one line per item, and one
 * human line per item on stderr, so an agent can read stdout alone.
 */
export const WRITE_COMMANDS = ["todo", "memory", "bookmark", "upload", "call"];

const COMMON = {
  project: { type: "string" },
  tag: { type: "string", multiple: true },
};

function parse(argv, options) {
  return parseArgs({
    args: argv,
    options: { ...COMMON, ...options },
    allowPositionals: true,
    strict: true,
  });
}

/** `--x TEXT` or `--x-file FILE` (`-` for stdin); undefined when neither. */
function text(values, name) {
  const inline = values[name];
  const file = values[`${name}-file`];
  if (inline !== undefined && file !== undefined)
    throw new Error(`Give --${name} or --${name}-file, not both.`);
  if (file !== undefined) return readFileSync(file === "-" ? 0 : file, "utf8");
  return inline;
}

function subcommand(name, positionals, verbs) {
  const [verb, ...rest] = positionals;
  if (!verbs.includes(verb))
    throw new Error(
      `usage: valise ${name} ${verbs.join("|")} …; see valise help ${name}`,
    );
  return rest;
}

function emit(result) {
  console.log(JSON.stringify(result));
}

export async function runWriteCommand(command, argv) {
  const creds = credentials();
  switch (command) {
    case "todo": {
      const { values, positionals } = parse(argv, {
        body: { type: "string" },
        "body-file": { type: "string" },
      });
      const words = subcommand("todo", positionals, ["add"]);
      const title = words.join(" ").trim();
      if (!title) throw new Error("valise todo add needs a title.");
      if (!values.project)
        throw new Error(
          "valise todo add needs --project, the project that owns the work.",
        );
      const body = text(values, "body");
      const result = await callTool(
        "create_todo",
        {
          title,
          project: values.project,
          ...(body ? { body } : {}),
          ...(values.tag ? { tags: values.tag } : {}),
        },
        { creds },
      );
      emit(result);
      done(
        "To-do filed",
        `${result.id}${result.url ? ` · ${result.url}` : ""}`,
      );
      return;
    }
    case "memory": {
      const { values, positionals } = parse(argv, {
        body: { type: "string" },
        "body-file": { type: "string" },
        type: { type: "string", default: "insight" },
        provenance: { type: "string" },
      });
      const words = subcommand("memory", positionals, ["add"]);
      const body = text(values, "body");
      if (!body?.trim())
        throw new Error(
          "valise memory add needs --body TEXT or --body-file FILE (- for stdin).",
        );
      const title =
        words.join(" ").trim() ||
        (values["body-file"] && values["body-file"] !== "-"
          ? firstHeading(body)
          : null);
      if (!title)
        throw new Error(
          "valise memory add needs a title: the claim in one sentence.",
        );
      if (!values.tag?.length)
        throw new Error("valise memory add needs at least one --tag.");
      const result = await callTool(
        "save_memory",
        {
          title,
          body,
          type: values.type,
          tags: values.tag,
          ...(values.project ? { project: values.project } : {}),
          ...(values.provenance ? { provenance: values.provenance } : {}),
        },
        { creds },
      );
      emit(result);
      done("Memory saved", result.id ?? "");
      return;
    }
    case "bookmark": {
      const { values, positionals } = parse(argv, {
        title: { type: "string" },
        notes: { type: "string" },
        "notes-file": { type: "string" },
      });
      const [url, ...extra] = subcommand("bookmark", positionals, ["add"]);
      if (!url || extra.length)
        throw new Error("valise bookmark add takes one URL.");
      new URL(url);
      const notes = text(values, "notes");
      const result = await callTool(
        "save_source",
        {
          kind: "bookmark",
          url,
          ...(values.title ? { title: values.title } : {}),
          ...(notes ? { notes } : {}),
          ...(values.project ? { project: values.project } : {}),
          ...(values.tag ? { tags: values.tag } : {}),
        },
        { creds },
      );
      emit(result);
      done("Bookmark saved", result.id ?? url);
      return;
    }
    case "upload": {
      const { values, positionals: files } = parse(argv, {
        title: { type: "string" },
        description: { type: "string" },
      });
      if (!files.length)
        throw new Error("valise upload needs at least one file.");
      if (values.title && files.length > 1)
        throw new Error("--title names one file; leave it out for several.");
      const fields = {
        ...(values.title ? { title: values.title } : {}),
        ...(values.description ? { description: values.description } : {}),
        ...(values.project ? { project: values.project } : {}),
        ...(values.tag ? { tags: values.tag } : {}),
      };
      let refused = 0;
      // One at a time: each file is one tool call and one PUT, and a batch
      // of fifty notes should not trip the per-user rate limit.
      for (const file of files) {
        try {
          const result = await uploadFile(file, fields, { creds });
          emit(result);
          done(file, `${result.id} · ${result.size} bytes`);
        } catch (error) {
          refused += 1;
          emit({ file, error: error.message });
          failed(file, error.message);
        }
      }
      if (files.length > 1)
        console.error(
          dim(
            `\n  ${files.length - refused} of ${files.length} files stored.\n`,
          ),
        );
      if (refused) process.exitCode = 1;
      return;
    }
    case "call": {
      const [name, json, ...extra] = argv;
      if (!name || name.startsWith("-") || extra.length)
        throw new Error("usage: valise call TOOL [JSON | -]");
      const raw = json === "-" ? readFileSync(0, "utf8") : (json ?? "{}");
      let args;
      try {
        args = JSON.parse(raw || "{}");
      } catch {
        throw new Error("The arguments must be one JSON object.");
      }
      if (args === null || typeof args !== "object" || Array.isArray(args))
        throw new Error("The arguments must be one JSON object.");
      emit(await callTool(name, args, { creds }));
      return;
    }
  }
}
