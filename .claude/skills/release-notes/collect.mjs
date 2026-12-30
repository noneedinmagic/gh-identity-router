#!/usr/bin/env node
// Prints, as JSON, the PRs merged between the previous `v*` tag and <tag>:
// [{number, title, labels, body, section}]. Reads tags and commits from the local clone and
// the PRs from GitHub through `gh`; it changes nothing.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ponytail: one `gh pr list` call; it fails rather than truncates at this many merged PRs.
// Page through a `--search merged:>=<previous tag's date>` query when that day comes.
const PR_LIMIT = 1000;

// The release-notes section a PR belongs in, from its title prefix.
export function sectionFor({ title, labels }) {
  if (/^chore(\([^)]*\))?: release \d+\.\d+\.\d+$/.test(title)) return "release";
  // Dependabot titles have no prefix.
  if (labels.includes("dependencies") || /^Bump \S+ from /.test(title)) return "maintenance";
  const type = title.match(/^(\w+)(\([^)]*\))?!?:/)?.[1];
  const sections = {
    feat: "new",
    fix: "fixes",
    docs: "documentation",
    test: "maintenance",
    chore: "maintenance",
    ci: "maintenance"
  };
  return Object.hasOwn(sections, type) ? sections[type] : "other";
}

const run = (cmd, args) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024
  }).trim();

function collect(tag) {
  const ref = `refs/tags/${tag}`;
  try {
    run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`unknown tag "${tag}" (not in this clone; try: git fetch origin --tags)`);
  }
  // A shallow clone would silently cut the commit range short.
  if (run("git", ["rev-parse", "--is-shallow-repository"]) !== "false") {
    throw new Error("this clone is shallow; run: git fetch --unshallow --tags");
  }
  const previous = run("git", ["tag", "--list", "v*", "--merged", ref, "--sort=v:refname"])
    .split("\n")
    .filter((name) => name && name !== tag)
    .pop();
  const range = previous ? `refs/tags/${previous}..${ref}` : ref;
  const commits = new Set(run("git", ["rev-list", range]).split("\n"));

  const merged = JSON.parse(
    run("gh", ["pr", "list", "--state", "merged", "--limit", String(PR_LIMIT), "--json", "number,title,labels,body,mergeCommit"])
  );
  if (merged.length >= PR_LIMIT) throw new Error(`more than ${PR_LIMIT - 1} merged PRs; raise PR_LIMIT or page`);

  // Matching merge commits, not "Merge pull request #N" subjects, also finds PRs that were
  // fast-forwarded.
  return merged
    .filter((pr) => commits.has(pr.mergeCommit?.oid))
    .sort((a, b) => a.number - b.number)
    .map(({ number, title, labels, body }) => {
      const pr = { number, title, labels: labels.map((l) => l.name), body };
      return { ...pr, section: sectionFor(pr) };
    });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tag, ...rest] = process.argv.slice(2);
  if (!tag || rest.length) {
    console.error("usage: collect.mjs <tag>");
    process.exit(2);
  }
  try {
    console.log(JSON.stringify(collect(tag), null, 2));
  } catch (error) {
    console.error(`collect: ${error.message}`);
    process.exit(1);
  }
}
