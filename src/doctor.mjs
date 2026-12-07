// `gh-identity-router doctor [--scan DIR]...`: report-only check that each owner's setup is
// aligned (token identity / commit author / footer) and that nothing visibly leaks. It never
// changes config or git settings, never prints a token, and never prints a clone's origin URL
// (a URL can carry `user:TOKEN@`); a clone is named by its path and the reason it misses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { decideStatus, detectRuntime, footerAllowed, footerHostOf, normalizeLogin, printFooter } from "./identity.mjs";
import {
  createAppJwt,
  DEFAULT_API_URL,
  fallsBackToMachine,
  loadPrivateKey,
  parseRepositoryOwner,
  readPatToken,
  redactSecrets,
  timedFetch
} from "./multi-account-token.mjs";
import { layout, remotePatterns } from "./setup.mjs";

const GIT_TIMEOUT_MS = 30_000;
// ponytail: clones are found by a bounded walk of each --scan directory; a repo nested
// deeper than this is not seen. Raise it, or take a glob, if that bites.
const SCAN_DEPTH = 4;

function git(env, args, cwd) {
  const result = spawnSync("git", args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", timeout: GIT_TIMEOUT_MS });

  if (result.error) {
    throw new Error(`git ${args[0]} failed: ${result.error.message}`);
  }

  return { status: result.status, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

// The login a routed credential acts as: an App's bot login (from its slug, so no
// installation token is minted) or a PAT's user. Never returns or prints the token itself.
async function tokenLogin(credential, name, { fetchImpl, apiUrl }) {
  const get = async (route, bearer) => {
    const response = await timedFetch(fetchImpl, `${apiUrl}${route}`, bearer);

    if (!response.ok) {
      throw new Error(`GET ${route} failed: ${response.status} ${response.statusText}`);
    }

    return response.json();
  };

  if (credential.type === "pat") {
    const login = (await get("/user", readPatToken({ name, tokenPath: credential.tokenPath }))).login;

    return login ? String(login) : fail("GET /user returned no login");
  }

  const slug = (await get("/app", createAppJwt(credential.appId, loadPrivateKey(credential.privateKeyPath)))).slug;

  return slug ? `${slug}[bot]` : fail("GET /app returned no slug");
}

function fail(message) {
  throw new Error(message);
}

function commitAuthor(env, url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-identity-router-doctor-"));

  try {
    git(env, ["init", "-q", dir]);
    git(env, ["-C", dir, "remote", "add", "origin", url]);

    const name = git(env, ["-C", dir, "config", "user.name"]).out;
    const email = git(env, ["-C", dir, "config", "user.email"]).out;

    return name || email ? `${name || "(no name)"} <${email || "no email"}>` : "(none set)";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function findRepos(dir, depth = SCAN_DEPTH) {
  const own = fs.existsSync(path.join(dir, ".git")) ? [dir] : [];

  if (depth === 0) {
    return own;
  }

  // Keep descending below a repository: submodules and nested clones have their own origin.
  return own.concat(fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git")
    .flatMap((entry) => findRepos(path.join(dir, entry.name), depth - 1)));
}

// Why an origin that matches none of the includeIf spellings misses, without repeating it.
function missReason(url, prefixes) {
  if (prefixes.some((prefix) => url.toLowerCase().startsWith(prefix.toLowerCase()))) {
    return "owner spelled with different case";
  }

  return /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/@]+@/i.test(url) ? "embedded username" : "spelling setup does not write";
}

export async function doctor({ config, scan = [], env = process.env, fetchImpl = fetch, apiUrl = DEFAULT_API_URL }) {
  const lines = [];
  const pending = [];
  let mismatches = 0;
  // Held back so an owner's report line prints before the mismatches under it.
  const mismatch = (text) => {
    mismatches += 1;
    pending.push(`MISMATCH: ${text}`);
  };

  for (const dir of scan) {
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      fail(`--scan directory does not exist: ${dir}`);
    }
  }

  const runtime = detectRuntime("", env);
  const authorOwners = [];

  for (const [owner, account] of Object.entries(config.accounts)) {
    const { credential, identity } = account;
    let token;
    let login = null;

    if (!credential) {
      token = fallsBackToMachine(config, account) ? "no routed credential (machine credential acts)" : "no routed credential (blocked)";
    } else {
      try {
        login = await tokenLogin(credential, owner, { fetchImpl, apiUrl });
        token = `${credential.type} ${login}`;
      } catch (error) {
        token = `${credential.type} UNRESOLVED (${error.message})`;
      }
    }

    let footer = "(none: no identity block)";

    if (identity) {
      const status = login === null ? null : decideStatus(login, identity.login, identity.kind, credential.type);

      if (!credential) {
        // No routed credential: the footer would derive from whatever acts, which doctor
        // cannot see. Never report a clean generated footer for it.
        if (!fallsBackToMachine(config, account)) {
          mismatch(`${owner} is blocked (no credential block and onMissingCredential is block); identity.sh --footer refuses`);
          footer = "(refused: account is blocked)";
        } else if (!footerAllowed(0, identity.kind, true)) {
          footer = "(none: kind is human)";
        } else {
          footer = "(unverified: the machine credential acts; run identity.sh --check to verify it matches the declaration)";
        }
      } else if (status !== 0) {
        mismatch(`${owner} token identity '${login ?? token}' != declared identity.login '${identity.login}'`);
        footer = "(refused: token identity does not match the declaration)";
      } else if (!footerAllowed(0, identity.kind, true)) {
        footer = "(none: kind is human)";
      } else {
        const state = {
          declaredName: identity.displayName ?? "",
          derived: normalizeLogin(login ?? identity.login),
          runtime,
          host: footerHostOf(identity)
        };

        footer = printFooter(state, {}, {}).trim().split("\n").at(-1);
      }
    }

    let author = "(no commit author declared)";
    const { commitName, commitEmail } = identity ?? {};

    // Mirror planIncludes: a half-declared or blank author is a config setup rejects.
    if ((commitName !== undefined || commitEmail !== undefined) && (!commitName?.trim() || !commitEmail?.trim())) {
      mismatch(`${owner} identity must set both commitName and commitEmail, or neither (setup would reject this)`);
      author = "(invalid commit author declaration)";
    } else if (commitName !== undefined) {
      authorOwners.push(owner);
      const want = `${commitName} <${commitEmail}>`;
      const urls = remotePatterns(owner).map((pattern) => pattern.replace("**", "doctor-probe"));
      const actual = urls.map((url) => commitAuthor(env, url));

      author = actual[0];
      urls.forEach((url, i) => {
        if (actual[i] !== want) {
          mismatch(`${owner} commit author '${actual[i]}' != declared '${want}' for origin ${url}`);
        }
      });
    }

    lines.push(`${owner} → ${token} / ${author} / ${footer}`, ...pending.splice(0));
  }

  const helper = path.join(layout(env.HOME ?? os.homedir()).bin, "git-credential-gh-identity-router");
  const generic = git(env, ["config", "--global", "--get-all", "credential.helper"]).out
    .split("\n")
    .filter((value) => value !== "" && value !== helper);

  lines.push(generic.length
    ? `WARNING: global credential.helper has ${generic.length} entry(ies) besides this tool's, answering for every host (${generic.map((v) => redactSecrets(v, config.secretRedaction)).join("; ")}); see: git config --global --get-all credential.helper`
    : "credential.helper: ok (no generic helper besides this tool's)");

  if (scan.length === 0) {
    lines.push("clones: skipped (pass --scan DIR, repeatable, to check existing clones)");
  } else if (authorOwners.length === 0) {
    lines.push("clones: nothing to check (no account sets commitName and commitEmail)");
  } else {
    const repos = scan.flatMap((dir) => findRepos(path.resolve(dir)));

    for (const repo of repos) {
      const origin = git(env, ["-C", repo, "config", "--get", "remote.origin.url"]).out;
      const owner = parseRepositoryOwner(origin);

      if (!authorOwners.includes(owner)) {
        continue;
      }

      const prefixes = remotePatterns(owner).map((pattern) => pattern.replace("**", ""));

      if (!prefixes.some((prefix) => origin.startsWith(prefix))) {
        mismatch(`${owner} clone ${repo} origin (${missReason(origin, prefixes)}) misses includeIf ${prefixes[0]}**; commits use the global author`);
      }
    }

    lines.push(...pending.splice(0), `clones: scanned ${repos.length} repo(s) under ${scan.length} dir(s)`);
  }

  lines.push(mismatches ? `doctor: ${mismatches} mismatch(es)` : "doctor: no mismatches found");

  return { lines, mismatches };
}
