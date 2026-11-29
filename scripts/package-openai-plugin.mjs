#!/usr/bin/env node
/**
 * Build the ZIP that OpenAI's plugin directory takes, from clients/valise:
 *
 *   node scripts/package-openai-plugin.mjs [out-dir]
 *
 * The directory refuses a ZIP with lifecycle hooks or nonempty MCP server
 * headers, and reads the server from `.mcp.json`, so this is not the plugin
 * folder as Codex installs it by hand: it keeps `.codex-plugin/plugin.json`,
 * the README, the LICENSE and the icons, writes `.mcp.json` from
 * `.codex.mcp.json` without its headers, and leaves out `hooks/` and
 * `scripts/`. The repository marketplace keeps both for a manual install.
 * The zip is reproducible (scripts/zip.mjs). It refuses a manifest the
 * directory would refuse. docs/operations/openai-plugin-directory.md.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { zip } from "./zip.mjs";

const PLUGIN = new URL("../clients/valise/", import.meta.url).pathname;
const REQUIRED_URLS = [
  "websiteURL",
  "supportURL",
  "privacyPolicyURL",
  "termsOfServiceURL",
];

/** Problems that would make the directory refuse the manifest or server file. */
export function directoryProblems(manifest, servers) {
  const problems = [];
  if (
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.name ?? "") ||
    manifest.name.length > 64
  )
    problems.push("name must be kebab-case, at most 64 characters.");
  for (const field of ["version", "description"])
    if (!manifest[field]) problems.push(`${field} is required.`);
  if (!manifest.author?.name) problems.push("author.name is required.");
  const face = manifest.interface;
  if (!face) return [...problems, "interface is required."];
  for (const [field, max] of [
    ["displayName", 30],
    ["shortDescription", 30],
    ["longDescription", 4000],
    ["developerName", 80],
  ]) {
    const value = face[field];
    if (value === undefined) {
      if (field === "displayName" || field === "shortDescription")
        problems.push(`interface.${field} is required.`);
    } else if (value.length > max)
      problems.push(`interface.${field} is over ${max} characters.`);
  }
  if (!face.category) problems.push("interface.category is required.");
  if (!Array.isArray(face.capabilities))
    problems.push("interface.capabilities must be a list, [] for none.");
  for (const field of ["composerIcon", "logo"])
    if (!face[field]?.startsWith("./"))
      problems.push(`interface.${field} must be a ./ path in the plugin.`);
  for (const field of REQUIRED_URLS)
    if (!/^https:\/\/\S+$/.test(face[field] ?? ""))
      problems.push(`interface.${field} must be an https URL.`);
  const entries = Object.entries(servers.mcpServers ?? {});
  if (entries.length !== 1) problems.push("exactly one MCP server is allowed.");
  for (const [name, server] of entries) {
    if (server.type !== "http" || !/^https:\/\//.test(server.url ?? ""))
      problems.push(`server ${name} must be a remote https server.`);
    for (const key of ["headers", "http_headers"])
      if (server[key] && Object.keys(server[key]).length)
        problems.push(`server ${name} has ${key}; the directory refuses them.`);
  }
  return problems;
}

/** The files of the directory ZIP, as [path, bytes]. */
export function directoryEntries(root = PLUGIN) {
  const read = (path) => readFileSync(join(root, path));
  const manifest = JSON.parse(read(".codex-plugin/plugin.json"));
  const { valise } = JSON.parse(read(".codex.mcp.json")).mcpServers;
  const { http_headers: _headers, headers: _also, ...server } = valise;
  const servers = { mcpServers: { valise: server } };
  const listed = { ...manifest, mcpServers: "./.mcp.json" };
  const icons = [
    ...new Set([manifest.interface?.composerIcon, manifest.interface?.logo]),
  ].filter(Boolean);
  return {
    manifest: listed,
    servers,
    entries: [
      [
        ".codex-plugin/plugin.json",
        Buffer.from(`${JSON.stringify(listed, null, 2)}\n`),
      ],
      [".mcp.json", Buffer.from(`${JSON.stringify(servers, null, 2)}\n`)],
      ["README.md", read("README.md")],
      ["LICENSE", read("LICENSE")],
      ...icons
        .filter((path) => existsSync(join(root, path)))
        .map((path) => [path.replace(/^\.\//, ""), read(path)]),
    ],
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = resolve(process.argv[2] ?? "release");
  const { manifest, servers, entries } = directoryEntries();
  const problems = directoryProblems(manifest, servers);
  for (const path of [
    manifest.interface?.composerIcon,
    manifest.interface?.logo,
  ])
    if (path && !entries.some(([name]) => `./${name}` === path))
      problems.push(`icon ${path} is not in clients/valise.`);
  if (problems.length) {
    for (const problem of problems) console.error(`package: ${problem}`);
    process.exit(1);
  }
  const bytes = zip(entries);
  await mkdir(out, { recursive: true });
  const target = join(out, `valise-openai-plugin-${manifest.version}.zip`);
  await writeFile(target, bytes);
  console.log(
    `${relative(process.cwd(), target)}  ${entries.length} files  ${bytes.length} bytes`,
  );
  console.log(`sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
}
