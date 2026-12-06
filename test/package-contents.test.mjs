// Keeps the published tarball honest: everything `setup` copies out of the package ships,
// and this repo's working files (tests, CI, scripts, design notes, agent instructions) do not.
// It asks npm what it would pack, so it checks the `files` allowlist in package.json as
// npm applies it, not a copy of the list.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// `targets()` in src/setup.mjs is not exported, so read its `src: "…"` strings from the
// text, the way test/agent-usage.test.mjs reads sources.
const setupText = fs.readFileSync(path.join(ROOT, "src", "setup.mjs"), "utf8");
const installSources = [...setupText.matchAll(/\bsrc:\s*"([^"]+)"/g)].map((m) => m[1]);

// --ignore-scripts: packing must not run anything from this repo. The timeout keeps a
// hung npm from hanging the suite. NODE_TEST_CONTEXT is set by `node --test` for its child
// processes; inherited by npm it makes `npm pack --json` print nothing, so drop it.
const { NODE_TEST_CONTEXT: _ignored, ...packEnv } = process.env;
const packOutput = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT,
    env: packEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000
  })
);
// npm 11 prints an array with one entry per package; npm 12 prints an object keyed by
// package name. The entry itself (`files[].path`) is the same in both.
const packEntry = Array.isArray(packOutput) ? packOutput[0] : Object.values(packOutput)[0];
const packed = packEntry.files.map((f) => f.path);

test("the install-target scan finds what setup copies", () => {
  // Guards the regex above: if setup.mjs is reshaped and the scan matches nothing, the
  // "every target ships" test would pass without checking anything.
  assert.ok(installSources.length >= 7, `found only ${installSources.length} install sources`);
  assert.ok(installSources.includes("src/multi-account-token.mjs"));
});

test("every file setup installs is in the tarball", () => {
  for (const src of installSources) {
    assert.ok(packed.includes(src), `${src} is an install target but not in the tarball`);
  }
});

test("the other files the package promises are in the tarball", () => {
  const promised = [
    "docs/agent-usage.md", // setup prints its installed path
    "bootstrap.example.json", // the README tells users to copy it
    "NOTICE", // Apache-2.0; npm does not add it automatically
    "SECURITY.md",
    "LICENSE", // npm adds these three itself
    "README.md",
    "package.json"
  ];
  for (const file of promised) assert.ok(packed.includes(file), `${file} is missing from the tarball`);
});

test("working files stay out of the tarball", () => {
  const prefixes = ["test/", ".github/", "scripts/", "docs/adr/", "docs/design/"];
  const files = ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"];
  const leaked = packed.filter((p) => files.includes(p) || prefixes.some((prefix) => p.startsWith(prefix)));
  assert.deepEqual(leaked, []);
});
