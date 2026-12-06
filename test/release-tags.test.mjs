// Exercises scripts/check-release-tags.sh, the gate the publish workflow runs before
// anything is sent to npm, against throwaway local repositories (a bare repo stands in for
// `origin`, so nothing here touches the network).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-release-tags.sh");
const TIMEOUT = 30_000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-tags-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Isolated git: no system or global config (signing, hooks, templates) leaks in, and CI
// runners without an identity can still commit.
const emptyGitConfig = path.join(tmp, "gitconfig");
fs.writeFileSync(emptyGitConfig, "");
const env = {
  PATH: process.env.PATH,
  HOME: tmp,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: emptyGitConfig,
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid"
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT }).trim();

let counter = 0;
// A work repo whose package.json says `version`, with a bare repo as `origin`.
// Returns the work dir and a `commit()` that adds another commit.
function makeRepo(version) {
  const dir = path.join(tmp, `case-${counter++}`);
  const origin = path.join(dir, "origin.git");
  const work = path.join(dir, "work");
  fs.mkdirSync(work, { recursive: true });
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(work, "init", "-q", "-b", "main");
  git(work, "remote", "add", "origin", origin);
  fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ name: "x", version }) + "\n");
  git(work, "add", "package.json");
  git(work, "commit", "-q", "-m", "release");
  git(work, "push", "-q", "origin", "main");
  return { work, commit: () => git(work, "commit", "-q", "--allow-empty", "-m", "later") };
}

const run = (work, refName) =>
  spawnSync("bash", [SCRIPT], { cwd: work, env: { ...env, GITHUB_REF_NAME: refName }, encoding: "utf8", timeout: TIMEOUT });

test("passes when the versions and both tags agree (lightweight v tag)", () => {
  const { work } = makeRepo("0.1.1");
  git(work, "tag", "v0.1.1");
  git(work, "push", "-q", "origin", "v0.1.1");
  const r = run(work, "publish/v0.1.1");
  assert.equal(r.status, 0, r.stderr);
});

test("passes when the v tag is annotated", () => {
  const { work } = makeRepo("0.1.1");
  git(work, "tag", "-a", "v0.1.1", "-m", "release");
  git(work, "push", "-q", "origin", "v0.1.1");
  const r = run(work, "publish/v0.1.1");
  assert.equal(r.status, 0, r.stderr);
});

// Everything else is consistent here (tags named after the version), so only the version
// rule can trip.
for (const version of ["v0.1.1", "01.2.3", "0.2.0-rc.1", "0.2.0+build", "1.2", "abc"]) {
  test(`rejects the version ${JSON.stringify(version)}`, () => {
    const { work } = makeRepo(version);
    git(work, "tag", `v${version}`);
    git(work, "push", "-q", "origin", `v${version}`);
    const r = run(work, `publish/v${version}`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not a plain MAJOR\.MINOR\.PATCH/);
  });
}

test("rejects a publish tag that does not match the version", () => {
  const { work } = makeRepo("0.1.1");
  git(work, "tag", "v0.1.1");
  git(work, "push", "-q", "origin", "v0.1.1");
  const r = run(work, "publish/v0.1.2");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not match package\.json version/);
});

test("rejects a missing v tag", () => {
  const { work } = makeRepo("0.1.1");
  const r = run(work, "publish/v0.1.1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not exist on origin/);
});

test("rejects a v tag that exists only locally", () => {
  const { work } = makeRepo("0.1.1");
  git(work, "tag", "v0.1.1"); // never pushed
  const r = run(work, "publish/v0.1.1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not exist on origin/);
});

test("rejects a v tag on a different commit than the one being built", () => {
  const { work, commit } = makeRepo("0.1.1");
  git(work, "tag", "v0.1.1");
  git(work, "push", "-q", "origin", "v0.1.1");
  commit(); // HEAD moves on; the v tag stays on the earlier commit
  const r = run(work, "publish/v0.1.1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /tag the same commit/);
});

test("rejects an annotated v tag on a different commit", () => {
  const { work, commit } = makeRepo("0.1.1");
  git(work, "tag", "-a", "v0.1.1", "-m", "release");
  git(work, "push", "-q", "origin", "v0.1.1");
  commit();
  const r = run(work, "publish/v0.1.1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /tag the same commit/);
});
