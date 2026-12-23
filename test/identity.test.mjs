import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  decideStatus,
  extractCseId,
  footerAllowed,
  gitCurrentBranch,
  guessBridgeSessionId,
  isBotShaped,
  normalizeLogin,
  printFooter,
  rcFragment,
  sessionFragment
} from "../src/identity.mjs";

test("normalizeLogin strips a bot suffix, an app prefix, or neither", () => {
  assert.equal(normalizeLogin("example-agent[bot]"), "example-agent");
  assert.equal(normalizeLogin("app/example-agent-two"), "example-agent-two");
  assert.equal(normalizeLogin("example-user"), "example-user");
  assert.equal(normalizeLogin(""), "");
});

test("isBotShaped recognizes a bot suffix or a leading app/ prefix only", () => {
  assert.equal(isBotShaped("example-agent[bot]"), true);
  assert.equal(isBotShaped("app/example-agent-two"), true);
  assert.equal(isBotShaped("example-user"), false);
  assert.equal(isBotShaped("foo/app/bar"), false);
});

test("decideStatus fails closed on a non-bot-shaped login unless the declaration vouches for exactly that login", () => {
  assert.equal(decideStatus("example-agent[bot]", "", ""), 0);
  assert.equal(decideStatus("example-agent[bot]", "example-agent", ""), 0);
  assert.equal(decideStatus("Example-Agent[bot]", "example-agent", ""), 0);
  assert.equal(decideStatus("example-agent[bot]", "example-agent-two", ""), 1);
  assert.equal(decideStatus("app/example-agent-two", "example-agent-two", ""), 0);
  assert.equal(decideStatus("example-user", "", ""), 2);
  assert.equal(decideStatus("example-user", "example-user", "agent"), 2);
  assert.equal(decideStatus("example-user", "example-user", "human"), 0);
  assert.equal(decideStatus("example-user", "someoneelse", "human"), 2);
  assert.equal(decideStatus("", "", ""), 2);
});

test("decideStatus accepts a PAT machine user only when the declared login is exactly the derived one", () => {
  assert.equal(decideStatus("example-machine", "example-machine", "agent", "pat"), 0);
  // A third party's (or the owner's own) PAT acts as a login the declaration doesn't name.
  assert.equal(decideStatus("example-user", "example-machine", "agent", "pat"), 2);
  assert.equal(decideStatus("example-user", "", "agent", "pat"), 2);
  // An App credential vouches for bot-shaped logins only.
  assert.equal(decideStatus("example-user", "example-user", "agent", "app"), 2);
});

test("footerAllowed suppresses the footer for any non-OK status, kind: human, or a missing identity", () => {
  assert.equal(footerAllowed(0, "agent", true), 1);
  assert.equal(footerAllowed(0, "human", true), 0);
  assert.equal(footerAllowed(0, "", false), 0);
  assert.equal(footerAllowed(1, "agent", true), 0);
  assert.equal(footerAllowed(2, "agent", true), 0);
});

test("sessionFragment renders only when CLAUDE_CODE_SESSION_ID is set", () => {
  assert.equal(sessionFragment({ CLAUDE_CODE_SESSION_ID: "abc-123" }), "<br>\nSession ID: `abc-123`");
  assert.equal(sessionFragment({}), "");
});

test("extractCseId pulls the id out of a worktree branch or directory shape", () => {
  assert.equal(extractCseId("worktree-bridge-cse_01B7sPkkAYoLP5RFCqD7KNFC"), "01B7sPkkAYoLP5RFCqD7KNFC");
  assert.equal(extractCseId("bridge-cse_abc123"), "abc123");
  assert.equal(extractCseId("main"), null);
});

test("guessBridgeSessionId prefers the branch, falls back to the working directory", () => {
  assert.equal(guessBridgeSessionId("worktree-bridge-cse_ABC", "/irrelevant"), "ABC");
  assert.equal(guessBridgeSessionId("", "/home/x/.claude/worktrees/bridge-cse_ABC123"), "ABC123");
  assert.equal(guessBridgeSessionId("main", "/home/x/plainrepo"), null);
});

test("rcFragment: a confirmed RC id wins over any bridged-signal guess", () => {
  assert.equal(
    rcFragment({ CLAUDE_CODE_BRIDGE_SESSION_ID: "session_abc" }, {}),
    "<br>\nRC: https://claude.ai/code/session_abc"
  );
});

test("rcFragment: no bridge signal at all renders nothing", () => {
  assert.equal(rcFragment({}, {}), "");
});

test("rcFragment: an ordinary session, where Claude Code sets only its child-session flag, renders nothing", () => {
  assert.equal(rcFragment({ CLAUDE_CODE_CHILD_SESSION: "1" }, { branch: "main", pwd: "/home/x/plainrepo" }), "");
});

test("rcFragment: a bridged signal with a guessable worktree name is marked guessed/unverified", () => {
  assert.equal(
    rcFragment(
      { CLAUDE_CODE_BRIDGE_OWNER_ACCOUNT_UUID: "owner" },
      { branch: "", pwd: "/home/x/.claude/worktrees/bridge-cse_ABC123" }
    ),
    "<br>\nRC (**guessed**, **unverified**): https://claude.ai/code/session_ABC123"
  );
});

test("rcFragment: a bridged signal with no guessable name says so plainly", () => {
  assert.equal(
    rcFragment({ CLAUDE_CODE_BRIDGE_OWNER_ACCOUNT_UUID: "owner" }, { branch: "", pwd: "/home/x/plainrepo" }),
    "<br>\nRC: bridged session, no URL available"
  );
});

test("printFooter renders the session id and RC fragments in order, and omits the host clause when blank", () => {
  const state = { declaredName: "", derived: "Example Agent", runtime: "Claude Code", host: "example-host" };

  assert.equal(
    printFooter(state, {}, {}),
    "\n\n***\n\n_Generated by Example Agent via Claude Code on `example-host`._\n"
  );
  assert.equal(
    printFooter(state, { CLAUDE_CODE_SESSION_ID: "abc-123" }, {}),
    "\n\n***\n\n_Generated by Example Agent via Claude Code on `example-host`.<br>\nSession ID: `abc-123`_\n"
  );
  assert.equal(
    printFooter(state, { CLAUDE_CODE_SESSION_ID: "abc-123", CLAUDE_CODE_BRIDGE_SESSION_ID: "session_abc" }, {}),
    "\n\n***\n\n_Generated by Example Agent via Claude Code on `example-host`.<br>\nSession ID: `abc-123`<br>\nRC: https://claude.ai/code/session_abc_\n"
  );
  assert.equal(
    printFooter({ ...state, host: "" }, {}, {}),
    "\n\n***\n\n_Generated by Example Agent via Claude Code._\n"
  );
});

// Same hazard as multi-account-token: a symlinked directory made main() skip, so
// --check and --footer exited 0 having checked and printed nothing.
test("identity runs main() when launched through a symlinked directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "identity-symlink-"));
  const link = path.join(dir, "src-link");

  fs.symlinkSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), link);

  const result = spawnSync(process.execPath, [path.join(link, "identity.mjs"), "--bogus"], { encoding: "utf8" });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown argument: --bogus/);
});

test("a git call that outlives its timeout reads as a failed one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "identity-git-stub-"));
  const stub = path.join(dir, "git");

  fs.writeFileSync(stub, "#!/bin/sh\nsleep 5\necho should-not-be-read\n", { mode: 0o755 });

  const started = Date.now();

  assert.equal(gitCurrentBranch({ gitBin: stub, timeoutMs: 200 }), "");
  assert.ok(Date.now() - started < 4000, "returned without waiting for the stub to finish");
});
