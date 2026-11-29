import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { zip } from "../../../scripts/zip.mjs";
import { manifestProblems } from "../package.mjs";

const manifest = JSON.parse(
  readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
);
const icons = Object.values(manifest.icons);

test("the shipped manifest passes the upload checks", () => {
  assert.deepEqual(manifestProblems(manifest, ["manifest.json", ...icons]), []);
});

test("a manifest the store would refuse is named, not zipped", () => {
  const problems = manifestProblems(
    { ...manifest, key: "MIIB", version: "1.02", icons: { 48: "icons/x.png" } },
    ["manifest.json", "icons/x.png"],
  );
  assert.ok(problems.some((p) => p.includes("key field")));
  assert.ok(problems.some((p) => p.includes('"1.02"')));
  assert.ok(problems.some((p) => p.includes("icons must include 128")));
});

test("the zip is reproducible and unzip reads it back", () => {
  const entries = [
    ["popup.html", Buffer.from("<!doctype html>".repeat(40))],
    ["icons/icon-16.png", Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ["manifest.json", Buffer.from(JSON.stringify(manifest))],
  ];
  const first = zip(entries);
  assert.deepEqual(zip([...entries].reverse()), first);
  const dir = mkdtempSync(join(tmpdir(), "valise-zip-"));
  try {
    const path = join(dir, "x.zip");
    writeFileSync(path, first);
    execFileSync("unzip", ["-q", path, "-d", join(dir, "out")]);
    assert.deepEqual(readdirSync(join(dir, "out")).sort(), [
      "icons",
      "manifest.json",
      "popup.html",
    ]);
    assert.equal(
      readFileSync(join(dir, "out", "popup.html"), "utf8"),
      "<!doctype html>".repeat(40),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
