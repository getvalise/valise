#!/usr/bin/env node
/**
 * Builds Valise.app (ADR-0027): the CLI as a Node single-executable engine,
 * the SwiftUI app around it, ad-hoc signed. macOS only; needs the Command
 * Line Tools, not Xcode.
 *
 *   node clients/valise-mac/build.mjs           build dist/Valise.app
 *   node clients/valise-mac/build.mjs --install build, replace /Applications/Valise.app, and reopen
 *   node clients/valise-mac/build.mjs --test    run the Swift tests only
 *
 * Set CODESIGN_IDENTITY to a "Developer ID Application: ..." identity to sign
 * with hardened runtime + timestamps; omitted, the app is ad-hoc signed ("-").
 *
 * The engine is the Node running this script, with the bundled CLI injected,
 * so build with the Node the app should carry (22 or later). Ad-hoc signing
 * means the app runs on the Mac that built it; Developer ID signing is
 * todo:tdo_6c8fedc2-1311-48f4-9010-afb17bc2b9d7.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "valise-cli", "valise.mjs");
const work = path.join(here, ".build", "engine");
const app = path.join(here, "dist", "Valise.app");

// The SEA fuse Node checks for; fixed by Node, see its single-executable docs.
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
// Pinned: the injector writes into the binary we ship.
const POSTJECT = "postject@1.0.0-alpha.6";

const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: "inherit", ...options });

if (process.platform !== "darwin") {
  console.error("build.mjs builds a macOS app; run it on a Mac.");
  process.exit(1);
}

/**
 * Swift Testing ships with the Command Line Tools without the search paths
 * `swift test` assumes under Xcode, and without the module of its Foundation
 * overlay, so tests build with that overlay off.
 */
function swiftTestFlags() {
  const developer = execFileSync("xcode-select", ["-p"], {
    encoding: "utf8",
  }).trim();
  if (!developer.endsWith("CommandLineTools")) return [];
  const frameworks = path.join(developer, "Library/Developer/Frameworks");
  // Swift 6.3's Testing framework loads `lib_TestingInterop.dylib` by rpath
  // from here; 6.2 has no such library, and an extra rpath costs nothing.
  const interop = path.join(developer, "Library/Developer/usr/lib");
  return [
    ["-Xswiftc", `-F${frameworks}`],
    ["-Xswiftc", "-Xfrontend", "-Xswiftc", "-disable-cross-import-overlays"],
    ["-Xlinker", `-F${frameworks}`],
    ["-Xlinker", "-rpath", "-Xlinker", frameworks],
    ["-Xlinker", "-rpath", "-Xlinker", interop],
  ].flat();
}

if (process.argv.includes("--test")) {
  run("swift", ["test", "--package-path", here, ...swiftTestFlags()]);
  process.exit(0);
}

async function buildEngine() {
  // Homebrew builds Node with single-executable support off, and the SEA
  // step then fails with a bare stack trace.
  if (process.config.variables.single_executable_application === false) {
    console.error(
      `${process.execPath} was built without single-executable support (Homebrew's Node is). ` +
        "Run this with Node from nodejs.org or a version manager, e.g. PATH=<that node's bin>:$PATH npm run mac:build.",
    );
    process.exit(1);
  }
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const { build } = await import("esbuild");
  // A single-executable runs its entry as CommonJS (Node 25.2).
  // `import.meta` is read only when not packaged, so its warning is expected.
  await build({
    entryPoints: [cli],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: path.join(work, "valise.cjs"),
    logLevel: "warning",
    logOverride: { "empty-import-meta": "silent" },
  });
  writeFileSync(
    path.join(work, "sea-config.json"),
    JSON.stringify({
      main: "valise.cjs",
      output: "sea-prep.blob",
      disableExperimentalSEAWarning: true,
    }),
  );
  run(process.execPath, ["--experimental-sea-config", "sea-config.json"], {
    cwd: work,
  });
  const binary = path.join(work, "valise");
  copyFileSync(process.execPath, binary);
  chmodSync(binary, 0o755);
  run("codesign", ["--remove-signature", binary]);
  run("npx", [
    "--yes",
    POSTJECT,
    binary,
    "NODE_SEA_BLOB",
    path.join(work, "sea-prep.blob"),
    "--sentinel-fuse",
    FUSE,
    "--macho-segment-name",
    "NODE_SEA",
  ]);
  return binary;
}

function buildApp() {
  run("swift", ["build", "-c", "release", "--package-path", here]);
  const bin = execFileSync(
    "swift",
    ["build", "-c", "release", "--package-path", here, "--show-bin-path"],
    { encoding: "utf8" },
  ).trim();
  return path.join(bin, "Valise");
}

const engine = await buildEngine();
const executable = buildApp();

rmSync(app, { recursive: true, force: true });
const contents = path.join(app, "Contents");
for (const dir of ["MacOS", "Resources", "Library/LaunchAgents"])
  mkdirSync(path.join(contents, dir), { recursive: true });
copyFileSync(
  path.join(here, "Bundle", "Info.plist"),
  path.join(contents, "Info.plist"),
);
copyFileSync(
  path.join(here, "Bundle", "run.valise.app.watch.plist"),
  path.join(contents, "Library/LaunchAgents/run.valise.app.watch.plist"),
);
copyFileSync(
  path.join(here, "Bundle", "AppIcon.icns"),
  path.join(contents, "Resources", "AppIcon.icns"),
);
copyFileSync(executable, path.join(contents, "MacOS", "Valise"));
copyFileSync(engine, path.join(contents, "Resources", "valise"));
chmodSync(path.join(contents, "MacOS", "Valise"), 0o755);
chmodSync(path.join(contents, "Resources", "valise"), 0o755);

// Inside out: the engine first, then the bundle that seals it.
const identity = process.env.CODESIGN_IDENTITY || "-";
const hardened = identity !== "-";
const engineSignArgs = [
  "--force",
  "--sign",
  identity,
  ...(hardened
    ? [
        "--options",
        "runtime",
        "--timestamp",
        "--entitlements",
        path.join(here, "Bundle", "valise-engine.entitlements"),
      ]
    : []),
  path.join(contents, "Resources", "valise"),
];
const appSignArgs = [
  "--force",
  "--sign",
  identity,
  ...(hardened ? ["--options", "runtime", "--timestamp"] : []),
  app,
];
run("codesign", engineSignArgs);
run("codesign", appSignArgs);
run("codesign", ["--verify", "--deep", "--strict", app]);

// The packaged engine answers, against an empty config, before the app ships.
JSON.parse(
  execFileSync(
    path.join(contents, "Resources", "valise"),
    ["status", "--json"],
    { encoding: "utf8", env: { ...process.env, VALISE_HOME: work } },
  ),
);
console.log(`Built ${path.relative(process.cwd(), app)}`);

if (process.argv.includes("--install")) {
  const target = "/Applications/Valise.app";
  try {
    execFileSync("osascript", ["-e", 'tell application "Valise" to quit'], {
      stdio: "ignore",
    });
  } catch {}
  rmSync(target, { recursive: true, force: true });
  run("ditto", [app, target]);
  run("open", [target]);
  console.log(`Installed and opened ${target}`);
}
