import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertPrivateFile,
  checkNodeVersion,
  classifyInstallations,
  createAppJwt,
  fallsBackToMachine,
  isMainModule,
  listAppInstallations,
  mintInstallationToken,
  parseArguments,
  parsePermissionsArgument,
  parseRepositoriesArgument,
  parseRepositoryOwner,
  readPatToken,
  redactSecrets,
  resolveAccount,
  validateAccountEntry,
  validateAppConfig,
  validateConfig,
  verifyInstallations,
  verifyPatAccount
} from "../src/multi-account-token.mjs";

const appCredential = { type: "app", appId: 123, privateKeyPath: "/private/key.pem" };

const rawConfig = {
  defaultAccount: "example-user",
  accounts: {
    "example-user": {
      accountId: 1,
      targetType: "user",
      credential: { ...appCredential, installationId: 11 }
    },
    "example-org": {
      accountId: 2,
      targetType: "organization",
      credential: { ...appCredential, installationId: 22 }
    }
  }
};

const config = validateConfig(rawConfig);

test("parses GitHub repository owners from supported forms", () => {
  assert.equal(parseRepositoryOwner("example-org/repo"), "example-org");
  assert.equal(parseRepositoryOwner("github.com/example-org/repo"), "example-org");
  assert.equal(parseRepositoryOwner("https://github.com/example-org/repo.git"), "example-org");
  assert.equal(parseRepositoryOwner("git@github.com:example-org/repo.git"), "example-org");
  assert.equal(parseRepositoryOwner("https://gitlab.com/example-org/repo"), null);
  assert.equal(parseRepositoryOwner("gitlab.com/example-org/repo"), null);
});

test("resolves selectors before the configured default", () => {
  assert.equal(resolveAccount(config, { repository: "example-org/repo" }).name, "example-org");
  assert.equal(resolveAccount(config, { remoteUrl: "https://github.com/example-org/repo.git" }).name, "example-org");
  assert.equal(resolveAccount(config, { environmentAccount: "example-org" }).name, "example-org");
  assert.equal(resolveAccount(config).name, "example-user");
});

test("rejects an owner detected from a repository when it is not allow-listed", () => {
  assert.throws(
    () => resolveAccount(config, { repository: "outsider/repo" }),
    (error) => /not allow-listed/.test(error.message) && error.blocked === true
  );
});

test("an unlisted owner under a top-level machine resolves to a bare machine account", () => {
  const machine = validateConfig({ ...rawConfig, onMissingCredential: "machine" });

  assert.deepEqual(resolveAccount(machine, { repository: "outsider/repo" }), { name: "outsider", onMissingCredential: "machine" });
});

test("fallsBackToMachine: the entry wins, then the top level, and anything else is block", () => {
  assert.equal(fallsBackToMachine({}, {}), false);
  assert.equal(fallsBackToMachine({ onMissingCredential: "machine" }, {}), true);
  assert.equal(fallsBackToMachine({ onMissingCredential: "machine" }, { onMissingCredential: "block" }), false);
  assert.equal(fallsBackToMachine({ onMissingCredential: "block" }, { onMissingCredential: "machine" }), true);
});

test("onMissingCredential and exitCodes reject typos, wrong case and non-strings instead of defaulting", () => {
  const bare = (value) => ({ ...rawConfig, accounts: { ...rawConfig.accounts, x: { accountId: 9, targetType: "user", onMissingCredential: value } } });

  for (const value of ["machin", "Machine", "BLOCK", "", true, 1, null]) {
    assert.throws(() => validateConfig(bare(value)), /Account x onMissingCredential must be machine or block/, String(value));
    assert.throws(() => validateConfig({ ...rawConfig, onMissingCredential: value }), /Config field onMissingCredential must be machine or block/, String(value));
  }

  for (const value of ["GH", "default", false]) {
    assert.throws(() => validateConfig({ ...rawConfig, exitCodes: value }), /Config field exitCodes must be distinct or gh/, String(value));
  }

  assert.equal(validateConfig({ ...rawConfig, exitCodes: "gh" }).exitCodes, "gh");
  assert.equal(validateConfig(bare("block")).accounts.x.onMissingCredential, "block");
});

test("onMissingCredential next to a credential block is rejected, not ignored", () => {
  assert.throws(
    () => validateAccountEntry("example-org", { ...rawConfig.accounts["example-org"], onMissingCredential: "machine" }),
    /example-org sets onMissingCredential next to a credential block/
  );
});

// secretRedaction "detected" echoes a value with no secret shape in it, so these still
// assert the offending string is named; the default hides it (next tests).
const detected = { ...config, secretRedaction: "detected" };

test("fails closed on a --repo value missing the /repo segment, naming the string", () => {
  assert.throws(
    () => resolveAccount(detected, { repository: "example-org" }),
    /Could not parse a GitHub owner from --repo: example-org/
  );
});

test("fails closed on a non-github.com remote URL, naming the string", () => {
  assert.throws(
    () => resolveAccount(detected, { remoteUrl: "https://gitlab.com/example-org/repo" }),
    /Could not parse a GitHub owner from remote URL: https:\/\/gitlab\.com\/example-org\/repo/
  );
});

test("fails closed on a bare HOST/OWNER/REPO selector for a non-github.com host", () => {
  assert.throws(
    () => resolveAccount(detected, { repository: "gitlab.com/example-org/repo" }),
    /Could not parse a GitHub owner from --repo: gitlab\.com\/example-org\/repo/
  );
});

test("redacts embedded credentials from an unparseable selector's error message", () => {
  assert.throws(
    () => resolveAccount(detected, { remoteUrl: "https://x-access-token:ghp_secret@gitlab.com/example-org/repo" }),
    (error) => {
      assert.match(error.message, /Could not parse a GitHub owner from remote URL: https:\/\/\[redacted\]@gitlab\.com\/example-org\/repo/);
      assert.doesNotMatch(error.message, /ghp_secret/);
      assert.doesNotMatch(error.message, /x-access-token/);

      return true;
    }
  );
});

test("by default an unparseable selector's whole value is replaced, whatever its shape", () => {
  for (const value of ["example-org", "ghp_abc123", "x-access-token:s3cret@gitlab.com/org/repo"]) {
    assert.throws(
      () => resolveAccount(config, { repository: value }),
      (error) => error.message === "Could not parse a GitHub owner from --repo: [redacted]",
      value
    );
  }
});

test("a token-shaped owner is unparseable, so the allow-list error never echoes it", () => {
  for (const [selectors, label] of [
    [{ repository: "ghp_AbCd123/repo" }, "--repo"],
    [{ remoteUrl: "https://github.com/github_pat_11AB/repo" }, "remote URL"],
    [{ account: "ghp_AbCd123" }, "--account"],
    [{ environmentAccount: "gho_AbCd123" }, "IDENTITY_ROUTER_ORG"]
  ]) {
    assert.throws(
      () => resolveAccount(config, selectors),
      (error) => error.message === `Could not parse a GitHub owner from ${label}: [redacted]`,
      label
    );
  }
});

test("secretRedaction detected replaces each known secret shape and echoes the rest", () => {
  for (const [value, expected] of [
    ["https://u:tok@gitlab.com/o/r", "https://[redacted]@gitlab.com/o/r"],
    ["https://user:pa?ss@gitlab.com/o/r", "https://[redacted]@gitlab.com/o/r"],
    ["https://gitlab.com/o/r?access_token=tok#frag", "https://gitlab.com/o/r?[redacted]#[redacted]"],
    ["x-access-token:tok@gitlab.com/o/r", "[redacted]@gitlab.com/o/r"],
    ["ghp_abc123", "[redacted]"],
    ["https://host/github_pat_11AB_cd/r", "https://host/[redacted]/r"],
    [" \thttps://u:tok@gitlab.com/o/r", "https://[redacted]@gitlab.com/o/r"],
    ["a#b\ntok", "a#[redacted]"],
    ["acme\u001b[31m", "acme?[31m"],
    ["acme", "acme"]
  ]) {
    assert.equal(redactSecrets(value, "detected"), expected, value);
  }
});

test("secretRedaction rejects an unknown mode instead of defaulting", () => {
  for (const value of ["detect", "Whole-value", "none", true]) {
    assert.throws(() => validateConfig({ ...rawConfig, secretRedaction: value }), /Config field secretRedaction must be whole-value or detected/, String(value));
  }

  assert.equal(validateConfig({ ...rawConfig, secretRedaction: "detected" }).secretRedaction, "detected");
});

test("falls through to the next selector when repository/remoteUrl are simply absent", () => {
  assert.equal(
    resolveAccount(config, { repository: undefined, environmentAccount: "example-org" }).name,
    "example-org"
  );
});

test("validates account configuration", () => {
  assert.throws(
    () => validateConfig({ ...rawConfig, defaultAccount: "missing" }),
    /Default account is not allow-listed/
  );
  assert.throws(
    () => validateConfig({
      ...rawConfig,
      accounts: {
        ...rawConfig.accounts,
        "example-org": { ...rawConfig.accounts["example-org"], targetType: "Enterprise" }
      }
    }),
    /targetType must be user or organization, got "Enterprise"/
  );
});

test("targetType is case-insensitive on input and stored lowercase", () => {
  const stored = (targetType) => validateAccountEntry("example-org", { ...rawConfig.accounts["example-org"], targetType }).targetType;

  for (const input of ["organization", "Organization", "ORGANIZATION", "oRgAnIzAtIoN"]) {
    assert.equal(stored(input), "organization", input);
  }

  for (const input of ["user", "User", "USER"]) {
    assert.equal(stored(input), "user", input);
  }

  for (const input of ["org", "bot", "", 5, null]) {
    assert.throws(() => stored(input), new RegExp(`got ${JSON.stringify(input).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), String(input));
  }
});

test("creates a signed app JWT with the expected claims", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = createAppJwt("123", privateKey, 1_000);
  const [header, payload, signature] = jwt.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());

  assert.equal(JSON.parse(Buffer.from(header, "base64url").toString()).alg, "RS256");
  assert.deepEqual(claims, { iat: 940, exp: 1540, iss: "123" });
  assert.equal(
    crypto.verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, "base64url")),
    true
  );
});

test("validates installation metadata before minting a token", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests = [];
  const responses = [
    {
      id: 22,
      account: { id: 2, login: "example-org" },
      target_type: "Organization",
      suspended_at: null
    },
    { token: "installation-token" }
  ];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    const body = responses.shift();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  const token = await mintInstallationToken({
    account: resolveAccount(config, { account: "example-org" }),
    privateKey,
    fetchImpl,
    apiUrl: "https://example.test"
  });

  assert.equal(token, "installation-token");
  assert.equal(requests[0].url, "https://example.test/app/installations/22");
  assert.equal(requests[1].options.method, "POST");
  assert.match(requests[0].options.headers.Authorization, /^Bearer /);
});

test("mints an unscoped token by default, with no request body", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests = [];
  const responses = [
    {
      id: 22,
      account: { id: 2, login: "example-org" },
      target_type: "Organization",
      suspended_at: null
    },
    { token: "installation-token" }
  ];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    const body = responses.shift();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  await mintInstallationToken({
    account: resolveAccount(config, { account: "example-org" }),
    privateKey,
    fetchImpl,
    apiUrl: "https://example.test"
  });

  assert.equal(requests[1].options.body, undefined);
});

test("mints a token scoped to repositories and permissions when requested", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests = [];
  const responses = [
    {
      id: 22,
      account: { id: 2, login: "example-org" },
      target_type: "Organization",
      suspended_at: null
    },
    { token: "installation-token" }
  ];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    const body = responses.shift();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  await mintInstallationToken({
    account: resolveAccount(config, { account: "example-org" }),
    privateKey,
    fetchImpl,
    apiUrl: "https://example.test",
    repositories: ["repo-a", "repo-b"],
    permissions: { contents: "write", pull_requests: "write" }
  });

  assert.deepEqual(JSON.parse(requests[1].options.body), {
    repositories: ["repo-a", "repo-b"],
    permissions: { contents: "write", pull_requests: "write" }
  });
  assert.equal(requests[1].options.headers["Content-Type"], "application/json");
});

test("parseRepositoriesArgument splits and trims a comma-separated list", () => {
  assert.deepEqual(parseRepositoriesArgument("repo-a, repo-b ,repo-c"), ["repo-a", "repo-b", "repo-c"]);
});

test("parseRepositoriesArgument rejects a value with no repository names", () => {
  assert.throws(() => parseRepositoriesArgument(" , "), /must list at least one repository name/);
});

test("parsePermissionsArgument splits key=value pairs and rejects malformed entries", () => {
  assert.deepEqual(
    parsePermissionsArgument("contents=write, pull_requests = write"),
    { contents: "write", pull_requests: "write" }
  );
  assert.throws(() => parsePermissionsArgument("contents"), /Invalid --permissions entry/);
  assert.throws(() => parsePermissionsArgument("=write"), /Invalid --permissions entry/);
});

test("parsePermissionsArgument rejects a value with no pairs", () => {
  assert.throws(() => parsePermissionsArgument(" , "), /must list at least one key=value pair/);
});

test("parseArguments wires --repositories and --permissions into the parsed result", () => {
  assert.deepEqual(
    parseArguments(["--repositories", "repo-a,repo-b", "--permissions", "contents=write"]),
    {
      verify: false,
      discoverInstallations: false,
      repositories: ["repo-a", "repo-b"],
      permissions: { contents: "write" }
    }
  );
});

test("parseArguments rejects an unknown flag rather than ignoring a typo", () => {
  assert.throws(() => parseArguments(["--repositorys", "repo-a"]), /Unknown argument: --repositorys/);
});

test("surfaces a GitHub API timeout through fail() with the URL named", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fetchImpl = async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  };

  await assert.rejects(
    mintInstallationToken({
      account: resolveAccount(config, { account: "example-org" }),
      privateKey,
      fetchImpl,
      apiUrl: "https://example.test"
    }),
    /GitHub API request timed out after \d+ms: https:\/\/example\.test\/app\/installations\/22/
  );
});

test("reports configured problems and unexpected public installations", () => {
  const result = classifyInstallations(config, [
    {
      id: 11,
      account: { id: 1, login: "example-user" },
      target_type: "User",
      suspended_at: null
    },
    {
      id: 99,
      account: { id: 99, login: "outsider" },
      target_type: "Organization",
      suspended_at: null
    }
  ]);

  assert.deepEqual(result.valid, ["example-user"]);
  assert.deepEqual(result.problems, [
    { name: "example-org", reason: "configured installation was not returned by GitHub" }
  ]);
  assert.equal(result.unexpected[0].account.login, "outsider");
});

test("validates the bootstrap app config for installation discovery", () => {
  assert.deepEqual(
    validateAppConfig({
      appId: 123,
      installationId: 11,
      privateKeyPath: "/private/key.pem"
    }),
    { appId: "123", privateKeyPath: "/private/key.pem" }
  );
});

test("requires private permissions for config and key files", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-private-"));
  const privateFile = path.join(tempDir, "private");

  fs.writeFileSync(privateFile, "fixture", { mode: 0o600 });
  assert.doesNotThrow(() => assertPrivateFile(privateFile, "Fixture"));
  fs.chmodSync(privateFile, 0o640);
  assert.throws(
    () => assertPrivateFile(privateFile, "Fixture"),
    /must not be readable or writable by group or others/
  );
});

test("lists all app installations for config discovery", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    account: { id: index + 1, login: `account-${index + 1}` }
  }));
  const pages = [firstPage, [{ id: 101, account: { id: 101, login: "example-org" } }]];
  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    return new Response(JSON.stringify(pages.shift()), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  const installations = await listAppInstallations({
    appConfig: { appId: "123", privateKeyPath: "/private/key.pem" },
    privateKey,
    fetchImpl,
    apiUrl: "https://example.test"
  });

  assert.equal(installations.length, 101);
  assert.equal(installations.at(-1).account.login, "example-org");
  assert.deepEqual(requestedUrls, [
    "https://example.test/app/installations?per_page=100&page=1",
    "https://example.test/app/installations?per_page=100&page=2"
  ]);
});

const patAccountEntry = {
  accountId: 3,
  targetType: "organization",
  credential: { type: "pat", tokenPath: "/private/example-org-two.token" }
};

function patEntryAt(tokenPath, extra = {}) {
  return { ...patAccountEntry, credential: { type: "pat", tokenPath }, ...extra };
}

const exampleIdentity = { login: "example-agent", displayName: "Example Agent", kind: "agent" };

test("validateAccountEntry accepts a credential only, an identity only, or both", () => {
  const credentialOnly = validateAccountEntry("example-org", rawConfig.accounts["example-org"]);
  assert.deepEqual(credentialOnly, {
    accountId: 2,
    targetType: "organization",
    host: "github.com",
    credential: { type: "app", appId: "123", privateKeyPath: "/private/key.pem", installationId: 22 }
  });

  const identityOnly = validateAccountEntry("example-org", { accountId: 2, targetType: "organization", identity: exampleIdentity });
  assert.equal(identityOnly.credential, undefined);
  assert.deepEqual(identityOnly.identity, exampleIdentity);

  const both = validateAccountEntry("example-org", { ...rawConfig.accounts["example-org"], identity: exampleIdentity });
  assert.equal(both.credential.installationId, 22);
  assert.equal(both.identity.login, "example-agent");

  assert.deepEqual(validateAccountEntry("example-org-two", patAccountEntry).credential, patAccountEntry.credential);
});

test("validateAccountEntry rejects an entry with neither block", () => {
  assert.throws(
    () => validateAccountEntry("example-org", { accountId: 2, targetType: "organization" }),
    /Account example-org needs a credential block, an identity block, or onMissingCredential/
  );
});

test("validateAccountEntry defaults identity.kind to agent and keeps footerHost absent vs empty distinct", () => {
  const absent = validateAccountEntry("example-org", { accountId: 2, targetType: "organization", identity: { login: "a" } });
  const empty = validateAccountEntry("example-org", { accountId: 2, targetType: "organization", identity: { login: "a", footerHost: "" } });

  assert.equal(absent.identity.kind, "agent");
  assert.equal("footerHost" in absent.identity, false);
  assert.equal(empty.identity.footerHost, "");
});

test("validateAccountEntry rejects bad identity fields", () => {
  const entry = (identity) => ({ accountId: 2, targetType: "organization", identity });

  assert.throws(() => validateAccountEntry("o", entry({})), /identity field login must be a non-empty string/);
  assert.throws(() => validateAccountEntry("o", entry({ login: "a", kind: "robot" })), /identity kind must be agent or human/);
  assert.throws(() => validateAccountEntry("o", entry({ login: "a", footerhost: "x" })), /identity has unknown field: footerhost/);
  assert.throws(() => validateAccountEntry("o", entry({ login: "a", commitEmail: 5 })), /field commitEmail must be a string/);
});

test("validateAccountEntry rejects an unknown or mismatched credential type, naming the account", () => {
  const entry = (credential) => ({ accountId: 2, targetType: "organization", credential });

  assert.throws(() => validateAccountEntry("example-org", entry({ type: "ssh" })), /Account example-org credential type must be app or pat, got: ssh/);
  assert.throws(() => validateAccountEntry("example-org", entry({})), /credential type must be app or pat/);
  assert.throws(
    () => validateAccountEntry("example-org", entry({ ...rawConfig.accounts["example-org"].credential, tokenPath: "/x" })),
    /credential \(type app\) has unknown field: tokenPath/
  );
  assert.throws(
    () => validateAccountEntry("example-org-two", entry({ ...patAccountEntry.credential, installationId: 99 })),
    /credential \(type pat\) has unknown field: installationId/
  );
  assert.throws(
    () => validateAccountEntry("example-org", entry({ type: "app", appId: 1, privateKeyPath: "/k" })),
    /credential field installationId must be a positive numeric ID/
  );
});

test("validateAccountEntry names the move for a pre-v0.1 flat entry rather than reporting no blocks", () => {
  assert.throws(
    () => validateAccountEntry("example-org", { type: "pat", accountId: 3, targetType: "organization", tokenPath: "/x" }),
    /sets type, tokenPath directly on the entry; move them under a "credential" block/
  );
  assert.throws(
    () => validateConfig({ ...rawConfig, appId: 123, privateKeyPath: "/k" }),
    /top level; move them under each App account's credential block/
  );
});

test("validateAccountEntry accepts host github.com and rejects any other host", () => {
  assert.equal(validateAccountEntry("o", { ...patAccountEntry, host: "github.com" }).host, "github.com");
  assert.throws(() => validateAccountEntry("o", { ...patAccountEntry, host: "ghe.example.test" }), /host must be github\.com/);
});

test("validateConfig accepts a config with no App-typed account", () => {
  const purePatConfig = validateConfig({
    defaultAccount: "example-org-two",
    accounts: { "example-org-two": patAccountEntry }
  });

  assert.equal(purePatConfig.accounts["example-org-two"].credential.type, "pat");
});

test("validateConfig rejects a PAT-typed defaultAccount when an App-typed account exists", () => {
  assert.throws(
    () => validateConfig({
      ...rawConfig,
      defaultAccount: "example-org-two",
      accounts: { ...rawConfig.accounts, "example-org-two": patAccountEntry }
    }),
    /Default account must be app-typed/
  );
});

test("validateConfig accepts a mixed config with an App-typed defaultAccount", () => {
  const mixedConfig = validateConfig({
    ...rawConfig,
    accounts: { ...rawConfig.accounts, "example-org-two": patAccountEntry }
  });

  assert.equal(mixedConfig.defaultAccount, "example-user");
  assert.equal(mixedConfig.accounts["example-org-two"].credential.type, "pat");
});

test("resolveAccount carries the type through for a PAT-typed account", () => {
  const mixedConfig = validateConfig({
    ...rawConfig,
    accounts: { ...rawConfig.accounts, "example-org-two": patAccountEntry }
  });

  assert.equal(resolveAccount(mixedConfig, { account: "example-org-two" }).credential.type, "pat");
});

test("readPatToken reads and trims the token file, refusing a group-readable file", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");

  fs.writeFileSync(tokenPath, "github_pat_example\n", { mode: 0o600 });
  assert.equal(readPatToken({ tokenPath }), "github_pat_example");

  fs.chmodSync(tokenPath, 0o644);
  assert.throws(
    () => readPatToken({ tokenPath }),
    /must not be readable or writable by group or others/
  );
});

test("readPatToken rejects a classic PAT", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");

  fs.writeFileSync(tokenPath, "ghp_classicexample\n", { mode: 0o600 });

  assert.throws(
    () => readPatToken({ tokenPath }),
    /must be a fine-grained PAT/
  );
});

test("classifyInstallations does not report a PAT-typed account as a missing installation", () => {
  const mixedConfig = validateConfig({
    ...rawConfig,
    accounts: { ...rawConfig.accounts, "example-org-two": patAccountEntry }
  });

  const result = classifyInstallations(mixedConfig, []);

  assert.equal(result.problems.some((problem) => problem.name === "example-org-two"), false);
});

test("verifyPatAccount uses /rate_limit for liveness and cross-checks owner metadata", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    if (url.endsWith("/rate_limit")) {
      return new Response("{}", { status: 200 });
    }
    return new Response(JSON.stringify({ id: 3, type: "Organization" }), { status: 200 });
  };

  const result = await verifyPatAccount(
    "example-org-two",
    patEntryAt(tokenPath),
    { fetchImpl, apiUrl: "https://example.test" }
  );

  assert.deepEqual(result, { name: "example-org-two", ok: true });
  assert.deepEqual(requestedUrls, [
    "https://example.test/rate_limit",
    "https://example.test/orgs/example-org-two"
  ]);
});

test("verifyPatAccount matches a lowercase user entry against GitHub's capitalised type", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const requestedUrls = [];
  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    return new Response(JSON.stringify({ id: 3, type: "User" }), { status: 200 });
  };

  const result = await verifyPatAccount(
    "example-user-two",
    patEntryAt(tokenPath, { targetType: "user" }),
    { fetchImpl, apiUrl: "https://example.test" }
  );

  assert.deepEqual(result, { name: "example-user-two", ok: true });
  assert.equal(requestedUrls.at(-1), "https://example.test/users/example-user-two");
});

test("verifyPatAccount reports a dead token as invalid rather than falling through", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const fetchImpl = async () => new Response("{}", { status: 401 });

  const result = await verifyPatAccount(
    "example-org-two",
    patEntryAt(tokenPath),
    { fetchImpl, apiUrl: "https://example.test" }
  );

  assert.deepEqual(result, { name: "example-org-two", ok: false, reason: "token is invalid or expired" });
});

test("verifyPatAccount reports an owner metadata mismatch", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const fetchImpl = async (url) => {
    if (url.endsWith("/rate_limit")) {
      return new Response("{}", { status: 200 });
    }
    return new Response(JSON.stringify({ id: 999, type: "Organization" }), { status: 200 });
  };

  const result = await verifyPatAccount(
    "example-org-two",
    patEntryAt(tokenPath),
    { fetchImpl, apiUrl: "https://example.test" }
  );

  assert.deepEqual(result, {
    name: "example-org-two",
    ok: false,
    reason: "owner metadata does not match example-org-two"
  });
});

test("verifyInstallations combines App classification and PAT checks without crashing on a pure-PAT config", async () => {
  const tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tokenDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const purePatConfig = validateConfig({
    defaultAccount: "example-org-two",
    accounts: { "example-org-two": patEntryAt(tokenPath) }
  });

  const fetchImpl = async (url) => {
    if (url.endsWith("/rate_limit")) {
      return new Response("{}", { status: 200 });
    }
    return new Response(JSON.stringify({ id: 3, type: "Organization" }), { status: 200 });
  };

  const result = await verifyInstallations({
    config: purePatConfig,
    privateKey: undefined,
    fetchImpl,
    apiUrl: "https://example.test"
  });

  assert.deepEqual(result, { valid: ["example-org-two"], problems: [], unexpected: [] });
});

test("--discover-installations fails cleanly on a config with no App", () => {
  const scriptPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/multi-account-token.mjs"
  );
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-discover-"));
  const configPath = path.join(tempDir, "config.json");
  const tokenPath = path.join(tempDir, "example-org-two.token");

  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });
  fs.writeFileSync(configPath, JSON.stringify({
    defaultAccount: "example-org-two",
    accounts: { "example-org-two": patEntryAt(tokenPath) }
  }), { mode: 0o600 });

  const result = spawnSync(process.execPath, [scriptPath, "--discover-installations"], {
    env: { ...process.env, IDENTITY_ROUTER_CONFIG: configPath },
    encoding: "utf8"
  });

  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /appId must be a positive numeric ID/);
});

test("--repositories/--permissions on a PAT-typed account fails rather than minting unscoped", () => {
  const scriptPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/multi-account-token.mjs"
  );
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-cli-"));
  const configPath = path.join(tempDir, "config.json");
  const tokenPath = path.join(tempDir, "example-org-two.token");

  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });
  fs.writeFileSync(configPath, JSON.stringify({
    defaultAccount: "example-org-two",
    accounts: { "example-org-two": patEntryAt(tokenPath) }
  }), { mode: 0o600 });

  const result = spawnSync(
    process.execPath,
    [scriptPath, "--account", "example-org-two", "--repositories", "repo-a"],
    { env: { ...process.env, IDENTITY_ROUTER_CONFIG: configPath }, encoding: "utf8" }
  );

  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pat-typed; --repositories\/--permissions only narrow/);
});

test("checkNodeVersion accepts versions at or above the minimum", () => {
  assert.equal(checkNodeVersion("22.0.0", 22), null);
  assert.equal(checkNodeVersion("24.2.0", 22), null);
});

test("checkNodeVersion rejects unsupported major versions with a clear message", () => {
  const message = checkNodeVersion("20.19.0", 22);

  assert.match(message, /requires Node\.js >=22/);
  assert.match(message, /20\.19\.0/);
  assert.match(checkNodeVersion("18.19.0", 22), /18\.19\.0/);
});

test("resolveAccount with allowDefault: false refuses to fall back to defaultAccount", () => {
  assert.throws(
    () => resolveAccount(config, {}, { allowDefault: false }),
    /No GitHub owner could be resolved/
  );
  assert.equal(resolveAccount(config, { repository: "example-org/repo" }, { allowDefault: false }).name, "example-org");
});

test("validateConfig accepts an identity-only default account", () => {
  const identityOnlyDefault = {
    defaultAccount: "example-org-two",
    accounts: { ...rawConfig.accounts, "example-org-two": { accountId: 3, targetType: "organization", identity: exampleIdentity } }
  };

  assert.equal(validateConfig(identityOnlyDefault).defaultAccount, "example-org-two");
});

test("mints with the App of the account's own credential block, not a shared one", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const otherApp = validateConfig({
    defaultAccount: "example-org",
    accounts: {
      "example-org": {
        accountId: 2,
        targetType: "organization",
        credential: { type: "app", appId: 777, privateKeyPath: "/other/key.pem", installationId: 22 }
      }
    }
  });
  const jwts = [];
  const responses = [
    { id: 22, account: { id: 2, login: "example-org" }, target_type: "Organization", suspended_at: null },
    { token: "installation-token" }
  ];
  const fetchImpl = async (url, options) => {
    jwts.push(options.headers.Authorization.replace("Bearer ", ""));
    return new Response(JSON.stringify(responses.shift()), { status: 200 });
  };

  await mintInstallationToken({
    account: resolveAccount(otherApp, { account: "example-org" }),
    privateKey,
    fetchImpl,
    apiUrl: "https://example.test"
  });

  assert.equal(JSON.parse(Buffer.from(jwts[0].split(".")[1], "base64url").toString()).iss, "777");
});

test("validateConfig rejects one App configured with two different key paths", () => {
  const entry = (installationId, privateKeyPath) => ({
    accountId: installationId,
    targetType: "organization",
    credential: { type: "app", appId: 100, privateKeyPath, installationId }
  });

  assert.throws(
    () => validateConfig({
      defaultAccount: "example-user",
      accounts: { "example-user": entry(11, "/keys/a.pem"), "example-org": entry(22, "/keys/copy-of-a.pem") }
    }),
    /App 100 has two privateKeyPath values/
  );
});

test("verifyInstallations lists and classifies installations once per distinct App", async () => {
  const twoApps = validateConfig({
    defaultAccount: "example-user",
    accounts: {
      "example-user": {
        accountId: 1,
        targetType: "user",
        credential: { type: "app", appId: 100, privateKeyPath: "/keys/a.pem", installationId: 11 }
      },
      "example-org": {
        accountId: 2,
        targetType: "organization",
        credential: { type: "app", appId: 200, privateKeyPath: "/keys/b.pem", installationId: 22 }
      }
    }
  });
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const loadedKeys = [];
  const installationsByApp = {
    100: [
      { id: 11, account: { id: 1, login: "example-user" }, target_type: "User", suspended_at: null },
      { id: 55, account: { id: 5, login: "stranger" }, target_type: "User", suspended_at: null }
    ],
    200: [{ id: 22, account: { id: 2, login: "example-org" }, target_type: "Organization", suspended_at: null }]
  };
  const fetchImpl = async (url, options) => {
    const iss = JSON.parse(Buffer.from(options.headers.Authorization.split(".")[1], "base64url").toString()).iss;

    return new Response(JSON.stringify(installationsByApp[iss]), { status: 200 });
  };

  const result = await verifyInstallations({
    config: twoApps,
    fetchImpl,
    apiUrl: "https://example.test",
    loadKey: (keyPath) => {
      loadedKeys.push(keyPath);

      return privateKey;
    }
  });

  assert.deepEqual(loadedKeys.sort(), ["/keys/a.pem", "/keys/b.pem"]);
  assert.deepEqual(result.valid.sort(), ["example-org", "example-user"]);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unexpected.map((installation) => installation.id), [55]);
});

test("verifyPatAccount checks the token acts as the declared identity.login", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-pat-"));
  const tokenPath = path.join(tempDir, "token");
  fs.writeFileSync(tokenPath, "github_pat_example", { mode: 0o600 });

  const entry = patEntryAt(tokenPath, { identity: { login: "example-machine", kind: "agent" } });
  const fetchFor = (actingLogin) => async (url) => {
    if (url.endsWith("/user")) {
      return new Response(JSON.stringify({ login: actingLogin }), { status: 200 });
    }

    return new Response(JSON.stringify({ id: 3, type: "Organization" }), { status: 200 });
  };

  assert.deepEqual(
    await verifyPatAccount("example-org-two", entry, { fetchImpl: fetchFor("Example-Machine"), apiUrl: "https://example.test" }),
    { name: "example-org-two", ok: true }
  );
  assert.deepEqual(
    await verifyPatAccount("example-org-two", entry, { fetchImpl: fetchFor("someone-else"), apiUrl: "https://example.test" }),
    {
      name: "example-org-two",
      ok: false,
      reason: "token acts as someone-else, not the declared identity.login example-machine"
    }
  );
});

test("config.example.json validates, covering credential-only, identity-only, and both", () => {
  const examplePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../config.example.json");
  const example = validateConfig(JSON.parse(fs.readFileSync(examplePath, "utf8")));

  assert.ok(example.accounts["your-user"].credential && example.accounts["your-user"].identity);
  assert.equal(example.accounts["your-org"].identity, undefined);
  assert.equal(example.accounts["identity-only-org"].credential, undefined);
  assert.equal(example.accounts["identity-only-org"].onMissingCredential, "machine");
  assert.equal(example.onMissingCredential, "block");
  assert.equal(example.accounts["contractor-org"].identity.footerHost, "");
});

test("bootstrap.example.json validates as a discovery bootstrap config", () => {
  const examplePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bootstrap.example.json");

  assert.deepEqual(validateAppConfig(JSON.parse(fs.readFileSync(examplePath, "utf8"))), {
    appId: "123456",
    privateKeyPath: "/home/USER/.config/gh-identity-router/private-key.pem"
  });
});

// Node realpaths the main module, but argv[1] keeps the launch spelling; a symlinked
// directory used to make main() silently skip and the process exit 0.
test("multi-account-token runs main() when launched through a symlinked directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-account-token-symlink-"));
  const link = path.join(dir, "src-link");

  fs.symlinkSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), link);

  const result = spawnSync(process.execPath, [path.join(link, "multi-account-token.mjs"), "--bogus"], { encoding: "utf8" });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown argument: --bogus/);
});

test("isMainModule is false, without throwing, when argv[1] is missing or does not resolve", () => {
  assert.equal(isMainModule(import.meta.url, null), false);
  assert.equal(isMainModule(import.meta.url, ""), false);
  assert.equal(isMainModule(import.meta.url, path.join(os.tmpdir(), "no-such-entrypoint.mjs")), false);
  assert.equal(isMainModule(import.meta.url, fileURLToPath(import.meta.url)), true);
});

// ---------------------------------------------------------------------------------------
// Account lookups find only the accounts the config lists, never inherited properties.
// ---------------------------------------------------------------------------------------

const patEntry = { accountId: 1, targetType: "user", credential: { type: "pat", tokenPath: "/t" } };
const patConfig = (extra = {}) => ({ defaultAccount: "a", accounts: { a: patEntry }, ...extra });

test("an inherited property name is not an account", () => {
  assert.throws(
    () => validateConfig(patConfig({ defaultAccount: "constructor" })),
    { message: "Default account is not allow-listed: constructor" }
  );

  for (const selectors of [{ repository: "constructor/x" }, { account: "constructor" }]) {
    assert.throws(
      () => resolveAccount(validateConfig(patConfig()), selectors),
      (error) => error.message === "GitHub account is not allow-listed: constructor" && error.blocked === true
    );
  }

  assert.deepEqual(
    resolveAccount(validateConfig(patConfig({ onMissingCredential: "machine" })), { repository: "constructor/x" }),
    { name: "constructor", onMissingCredential: "machine" }
  );
});

test("an account key __proto__ is rejected at load, naming it", () => {
  const accounts = JSON.parse(`{ "a": ${JSON.stringify(patEntry)}, "__proto__": ${JSON.stringify(patEntry)} }`);

  assert.throws(() => validateConfig(patConfig({ accounts })), { message: "Account key is not allowed: __proto__" });
});

test("a configured account named constructor still resolves as that account", () => {
  const cfg = validateConfig({ defaultAccount: "constructor", accounts: { constructor: patEntry } });

  assert.equal(resolveAccount(cfg, { repository: "constructor/x" }).accountId, 1);
  assert.equal(resolveAccount(cfg).name, "constructor");
});

// ---------------------------------------------------------------------------------------
// Numeric IDs and credential.type accept only values they can represent faithfully.
// ---------------------------------------------------------------------------------------

test("numeric IDs reject zero, arrays, and integers beyond 2^53 - 1, and accept digit strings", () => {
  const app = (extra) => ({ type: "app", appId: 1, privateKeyPath: "/k", installationId: 2, ...extra });
  const message = (label) => `${label} must be a positive numeric ID`;
  const bad = [0, "0", "00", [7], ["7"], "9007199254740993", "12345678901234567890", 2 ** 53, "-1", 1.5, "1.5", true];

  for (const value of bad) {
    assert.throws(() => validateAccountEntry("a", { ...patEntry, accountId: value }), { message: message("Account a field accountId") }, String(value));
    assert.throws(() => validateAccountEntry("a", { ...patEntry, credential: app({ appId: value }) }), { message: message("Account a credential field appId") }, String(value));
    assert.throws(() => validateAccountEntry("a", { ...patEntry, credential: app({ installationId: value }) }), { message: message("Account a credential field installationId") }, String(value));
    assert.throws(() => validateAppConfig({ appId: value, privateKeyPath: "/k" }), { message: message("Config field appId") }, String(value));
  }

  assert.equal(validateAccountEntry("a", { ...patEntry, accountId: "007" }).accountId, 7);
  assert.equal(validateAccountEntry("a", { ...patEntry, accountId: Number.MAX_SAFE_INTEGER }).accountId, Number.MAX_SAFE_INTEGER);
  assert.equal(validateAppConfig({ appId: "007", privateKeyPath: "/k" }).appId, "007");
});

test("credential type must be the string app or pat, arrays included", () => {
  const withType = (type) => () => validateAccountEntry("a", { ...patEntry, credential: { type, appId: 1, privateKeyPath: "/k", installationId: 2, tokenPath: "/t" } });

  // The existing message prints the value with `${}`, so an array shows as its elements.
  assert.throws(withType(["app"]), { message: "Account a credential type must be app or pat, got: app" });
  assert.throws(withType(["pat"]), { message: "Account a credential type must be app or pat, got: pat" });
});

// ---------------------------------------------------------------------------------------
// defaultAccount and unknown top-level keys are reported against the config itself.
// ---------------------------------------------------------------------------------------

test("a missing, numeric or blank defaultAccount is reported against defaultAccount", () => {
  for (const defaultAccount of [undefined, 5, "", "   ", null, ["a"]]) {
    assert.throws(
      () => validateConfig(patConfig({ defaultAccount })),
      { message: "Config field defaultAccount must be a non-empty string" },
      String(defaultAccount)
    );
  }

  assert.throws(() => validateConfig({ accounts: { "": patEntry }, defaultAccount: "a" }), { message: "Account name must be a non-empty string" });
});

test("unknown top-level config keys are rejected, in input order", () => {
  assert.throws(() => validateConfig(patConfig({ exitcodes: "gh" })), { message: "Config has unknown field: exitcodes" });
  assert.throws(
    () => validateConfig(patConfig({ onMissingCredentials: "machine", exitcodes: "gh" })),
    { message: "Config has unknown field: onMissingCredentials, exitcodes" }
  );
  assert.throws(() => validateConfig(JSON.parse('{ "defaultAccount": "a", "__proto__": 1 }')), { message: "Config has unknown field: __proto__" });

  for (const key of ["onMissingCredential", "exitCodes", "secretRedaction"]) {
    const value = { onMissingCredential: "block", exitCodes: "gh", secretRedaction: "detected" }[key];

    assert.equal(validateConfig(patConfig({ [key]: value }))[key], value);
  }
});
