#!/usr/bin/env node
/**
 * Keeps every Valise client manifest on one version and prepares releases.
 *
 *   node scripts/release.mjs --check [--tag vX.Y.Z]
 *     Verify every client manifest carries the same semver version (and
 *     matches --tag when passed). Exits 1 on drift.
 *
 *   node scripts/release.mjs <X.Y.Z>
 *     Update every client manifest to <X.Y.Z>, increment CFBundleVersion in
 *     clients/valise-mac/Bundle/Info.plist, and rebuild clients/valise/cli/valise.
 *
 *   node scripts/release.mjs --appcast --version X.Y.Z --build N --url URL --length BYTES [--signature SIG] [--out FILE]
 *     Emit a Sparkle-compatible appcast.xml for a release archive.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const JSON_MANIFESTS = [
  "clients/valise-cli/package.json",
  "clients/valise/.claude-plugin/plugin.json",
  "clients/valise/.codex-plugin/plugin.json",
  "clients/valise/.antigravity-plugin/plugin.json",
];

export const VERSION_MODULE = "clients/valise-cli/version.mjs";
export const MAC_INFO_PLIST = "clients/valise-mac/Bundle/Info.plist";

export const VERSION_FILES = [
  ...JSON_MANIFESTS,
  VERSION_MODULE,
  MAC_INFO_PLIST,
];

function readPlistKey(text, key) {
  const match = text.match(
    new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`),
  );
  return match ? match[1].trim() : null;
}

function replacePlistKey(text, key, value) {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]+(</string>)`);
  if (!pattern.test(text))
    throw new Error(`Missing <key>${key}</key> in ${MAC_INFO_PLIST}`);
  return text.replace(pattern, `$1${value}$2`);
}

/** Read the version recorded in every tracked client file. */
export function readVersions(root = ROOT) {
  const out = {};
  for (const rel of JSON_MANIFESTS) {
    const data = JSON.parse(readFileSync(path.join(root, rel), "utf8"));
    out[rel] = typeof data.version === "string" ? data.version : null;
  }
  const mod = readFileSync(path.join(root, VERSION_MODULE), "utf8");
  const modMatch = mod.match(/export const VERSION = "([^"]+)";/);
  out[VERSION_MODULE] = modMatch ? modMatch[1] : null;

  const plist = readFileSync(path.join(root, MAC_INFO_PLIST), "utf8");
  out[MAC_INFO_PLIST] = readPlistKey(plist, "CFBundleShortVersionString");
  return out;
}

/** Read CFBundleVersion from Info.plist as an integer. */
export function readMacBuildNumber(root = ROOT) {
  const plist = readFileSync(path.join(root, MAC_INFO_PLIST), "utf8");
  const raw = readPlistKey(plist, "CFBundleVersion");
  const num = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(num) ? num : 1;
}

/** Verify all client files carry the same valid semver (and match `tag` if given). */
export function checkVersions({ root = ROOT, tag = null } = {}) {
  const versions = readVersions(root);
  const errors = [];
  const expected = tag ? tag.replace(/^v/, "") : versions[JSON_MANIFESTS[0]];
  if (!expected || !SEMVER.test(expected)) {
    errors.push(`Invalid version: ${expected ?? "(missing)"}`);
  }
  for (const [file, version] of Object.entries(versions)) {
    if (version !== expected) {
      errors.push(
        `${file} has ${version ?? "(missing)"}, expected ${expected}`,
      );
    }
  }
  return { ok: errors.length === 0, version: expected, versions, errors };
}

/** Update every client file to `version` and increment CFBundleVersion. */
export function setVersions(version, { root = ROOT } = {}) {
  if (!SEMVER.test(version)) {
    throw new Error(`Expected semver X.Y.Z, got "${version}"`);
  }
  for (const rel of JSON_MANIFESTS) {
    const full = path.join(root, rel);
    const text = readFileSync(full, "utf8");
    const updated = text.replace(/("version"\s*:\s*)"[^"]+"/, `$1"${version}"`);
    if (updated === text && JSON.parse(text).version !== version) {
      throw new Error(`Could not update version in ${rel}`);
    }
    writeFileSync(full, updated);
  }

  const modPath = path.join(root, VERSION_MODULE);
  const modText = readFileSync(modPath, "utf8");
  const updatedMod = modText.replace(
    /export const VERSION = "[^"]+";/,
    `export const VERSION = "${version}";`,
  );
  writeFileSync(modPath, updatedMod);

  const plistPath = path.join(root, MAC_INFO_PLIST);
  let plistText = readFileSync(plistPath, "utf8");
  const nextBuild = readMacBuildNumber(root) + 1;
  plistText = replacePlistKey(plistText, "CFBundleShortVersionString", version);
  plistText = replacePlistKey(plistText, "CFBundleVersion", String(nextBuild));
  writeFileSync(plistPath, plistText);

  return { version, build: nextBuild };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Generate a Sparkle 2 appcast.xml for the macOS release archive. */
export function renderAppcast({
  version,
  build,
  url,
  length,
  signature = null,
  pubDate = new Date().toUTCString(),
  minOs = "14.0",
}) {
  const sigAttr = signature
    ? `\n        sparkle:edSignature="${escapeXml(signature)}"`
    : "";
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Valise for Mac</title>
    <link>https://github.com/getvalise/valise/releases</link>
    <description>Valise for Mac releases.</description>
    <language>en</language>
    <item>
      <title>Valise ${escapeXml(version)}</title>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <sparkle:version>${escapeXml(build)}</sparkle:version>
      <sparkle:shortVersionString>${escapeXml(version)}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>${escapeXml(minOs)}</sparkle:minimumSystemVersion>
      <enclosure
        url="${escapeXml(url)}"
        length="${escapeXml(length)}"
        type="application/octet-stream"${sigAttr}
      />
    </item>
  </channel>
</rss>
`;
}

function flag(args, name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--check")) {
    const tag = flag(args, "tag") ?? null;
    const result = checkVersions({ tag });
    if (!result.ok) {
      for (const err of result.errors) console.error(`release: ${err}`);
      process.exit(1);
    }
    console.log(`release: all client manifests at ${result.version}`);
    return;
  }

  if (args.includes("--appcast")) {
    const version = flag(args, "version");
    const build = flag(args, "build") ?? String(readMacBuildNumber());
    const url = flag(args, "url");
    const length = flag(args, "length");
    const signature = flag(args, "signature") ?? null;
    const out = flag(args, "out");
    if (!version || !url || !length) {
      console.error(
        "usage: node scripts/release.mjs --appcast --version X.Y.Z --url URL --length BYTES [--build N] [--signature SIG] [--out FILE]",
      );
      process.exit(1);
    }
    const xml = renderAppcast({ version, build, url, length, signature });
    if (out) writeFileSync(out, xml);
    else process.stdout.write(xml);
    return;
  }

  const version = args[0];
  if (!version || !SEMVER.test(version)) {
    console.error(
      "usage:\n  node scripts/release.mjs --check [--tag vX.Y.Z]\n  node scripts/release.mjs <X.Y.Z>",
    );
    process.exit(1);
  }
  const { build } = setVersions(version);
  execFileSync(
    process.execPath,
    [path.join(ROOT, "scripts/build-plugin-cli.mjs")],
    { stdio: "inherit" },
  );
  console.log(
    `Bumped all client manifests to ${version} (macOS build ${build}).`,
  );
  console.log("Next:");
  console.log(`  git commit -am "Release v${version}"`);
  console.log(`  git tag v${version}`);
  console.log("  git push origin main --follow-tags");
}

if (import.meta.url === `file://${process.argv[1]}`) main();
