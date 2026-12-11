// The /release-notes skill's grouping of PRs by title prefix. collect.mjs only talks to
// git and gh when run as a program, so importing it here touches neither.
import assert from "node:assert/strict";
import test from "node:test";
import { sectionFor } from "../.claude/skills/release-notes/collect.mjs";

test("a PR's release-notes section follows its title prefix", () => {
  const cases = [
    ["feat: add a doctor command", "new"],
    ["fix(gh)!: refuse an empty --repo", "fixes"],
    ["docs: make discovery work from an npm install", "documentation"],
    ["test: pin the error text", "maintenance"],
    ["chore: drop the migration support", "maintenance"],
    ["ci: test Node 22/24/26", "maintenance"],
    ["Bump actions/setup-node from 7.1.0 to 7.2.0", "maintenance"],
    ["chore: release 0.1.1", "release"],
    ["chore: release the lock on early exit", "maintenance"],
    ["Add runtime Node major-version check at the entrypoint", "other"],
    ["refactor: split the setup module", "other"]
  ];
  for (const [title, section] of cases) assert.equal(sectionFor({ title, labels: [] }), section, title);
  assert.equal(sectionFor({ title: "build: update the lockfile", labels: ["dependencies"] }), "maintenance");
});
