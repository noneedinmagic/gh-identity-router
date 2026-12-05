#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const API_VERSION = "2022-11-28";
const DEFAULT_API_URL = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_NODE_MAJOR = 20;

export function checkNodeVersion(nodeVersion, minMajor = MIN_NODE_MAJOR) {
  const major = Number.parseInt(String(nodeVersion).split(".")[0], 10);

  if (Number.isNaN(major) || major < minMajor) {
    return `gh-identity-router requires Node.js >=${minMajor}, found ${nodeVersion}`;
  }

  return null;
}

// Node realpaths the main module before it builds import.meta.url, but process.argv[1]
// keeps the spelling the process was launched with. A symlink anywhere in that path (a
// symlinked directory or HOME, a dotfile manager) makes the two differ, so compare real
// paths on both sides. An argv[1] that is absent (`node -e`) or does not resolve means
// "not the entry point", never an exception. import.meta.main would do this on Node 24.2+
// only, and this package supports Node 20.
export function isMainModule(moduleUrl, argv1 = process.argv[1]) {
  if (!argv1) {
    return false;
  }

  try {
    return fs.realpathSync(fileURLToPath(moduleUrl)) === fs.realpathSync(argv1);
  } catch {
    return false;
  }
}

function fail(message) {
  throw new Error(message);
}

// The prefixes GitHub puts on its tokens. No GitHub org name contains `_`, so an owner
// that starts with one is a pasted token, and is treated as unparseable (docs/adr/0002).
const GITHUB_TOKEN_PREFIX = /(?:gh[pousr]_|github_pat_)/.source;
const TOKEN_SHAPED = new RegExp(`^${GITHUB_TOKEN_PREFIX}`, "i");

function normalizeAccount(value) {
  if (typeof value !== "string" || !value.trim()) {
    fail("Account name must be a non-empty string");
  }

  return value.trim().toLowerCase();
}

export function parseRepositoryOwner(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  let candidate = value.trim();

  if (candidate.startsWith("git@github.com:")) {
    candidate = candidate.slice("git@github.com:".length);
  } else {
    try {
      const url = new URL(candidate);

      if (url.hostname.toLowerCase() !== "github.com") {
        return null;
      }

      candidate = url.pathname;
    } catch {
      // gh accepts OWNER/REPO and HOST/OWNER/REPO in addition to URLs.
    }
  }

  const parts = candidate
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean);

  if (parts.length < 2 || parts.length > 3) {
    return null;
  }

  if (parts.length === 3 && parts[0].toLowerCase() !== "github.com") {
    return null;
  }

  const owner = normalizeAccount(parts.at(-2));

  return TOKEN_SHAPED.test(owner) ? null : owner;
}

// Reads the flat appId/privateKeyPath pair of a bootstrap config. Only
// --discover-installations uses it: discovery runs before any per-account credential
// block exists, so it cannot go through validateConfig.
export function validateAppConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    fail("Config must be a JSON object");
  }

  if (!config.appId || !String(config.appId).match(/^\d+$/)) {
    fail("Config field appId must be a positive numeric ID");
  }

  if (typeof config.privateKeyPath !== "string" || !config.privateKeyPath) {
    fail("Config field privateKeyPath must be a non-empty path");
  }

  return {
    appId: String(config.appId),
    privateKeyPath: config.privateKeyPath
  };
}

export function assertPrivateFile(filePath, label) {
  let stat;

  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    fail(`Failed to inspect ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!stat.isFile()) {
    fail(`${label} must be a regular file`);
  }

  if ((stat.mode & 0o077) !== 0) {
    fail(`${label} must not be readable or writable by group or others`);
  }
}

// SPIKE ONLY, not for merge: the v0.1 entry/credential/identity/config validators
// re-expressed with zod. Messages and first-error order follow v0.1; spike-32/diff.mjs
// compares both implementations on a corpus. The v0.1 original is spike-32/baseline.mjs.
const ENTRY_KEYS = ["accountId", "targetType", "host", "credential", "identity", "onMissingCredential"];
// Pre-v0.1 entries carried these flat on the entry; name the move instead of letting an
// old config fail as "neither block present".
const FLAT_CREDENTIAL_KEYS = ["type", "installationId", "tokenPath"];
const CREDENTIAL_KEYS = {
  app: ["type", "appId", "privateKeyPath", "installationId"],
  pat: ["type", "tokenPath"]
};
const IDENTITY_KEYS = ["login", "displayName", "footerHost", "kind", "commitName", "commitEmail"];
const IDENTITY_KINDS = ["agent", "human"];
const SUPPORTED_HOST = "github.com";
const MISSING_CREDENTIAL_POLICIES = ["machine", "block"];
const EXIT_CODE_MODES = ["distinct", "gh"];

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Stages run in order and only the first issue is read, which is what keeps v0.1's
// first-error-wins. Zod may still run a later stage after an earlier stage's issue, so a
// stage must tolerate input an earlier stage rejected.
const stage = (message) =>
  z.unknown().superRefine((value, ctx) => {
    const text = message(value);

    if (text) {
      ctx.addIssue({ code: "custom", message: text });
    }
  });

// The key set alone, checked ahead of every field so a typo'd key is the first error.
const onlyKeys = (allowed, label) =>
  z.strictObject(Object.fromEntries(allowed.map((key) => [key, z.unknown().optional()])), {
    error: (issue) => (issue.code === "unrecognized_keys" ? `${label} has unknown field: ${issue.keys.join(", ")}` : undefined)
  });

const objectOf = (label, message = `${label} must be an object`) => z.custom(isObject, message);
const nonEmpty = (message) => z.string(message).min(1, message);
const numericId = (message) => z.unknown().optional().refine((value) => value && /^\d+$/.test(String(value)), message);
const oneOf = (values, label, got = (value) => `got ${JSON.stringify(value)}`) =>
  z.enum(values, { error: (issue) => `${label} must be ${values.join(" or ")}, ${got(issue.input)}` });

const credentialSchema = (name) => {
  const label = `Account ${name} credential`;
  const app = z.object({
    type: z.literal("app"),
    appId: numericId(`${label} field appId must be a positive numeric ID`).transform((value) => String(Number(value))),
    privateKeyPath: nonEmpty(`${label} field privateKeyPath must be a non-empty string`),
    installationId: numericId(`${label} field installationId must be a positive numeric ID`).transform(Number)
  });
  const pat = z.object({ type: z.literal("pat"), tokenPath: nonEmpty(`${label} field tokenPath must be a non-empty string`) });

  return objectOf(label)
    .pipe(stage((raw) => (Object.hasOwn(CREDENTIAL_KEYS, raw.type) ? undefined : `${label} type must be app or pat, got: ${raw.type}`)))
    // Which keys are allowed depends on `type`, so this stays a stage rather than a strict schema.
    .pipe(
      stage((raw) => {
        const unknown = Object.keys(raw).filter((key) => !CREDENTIAL_KEYS[raw.type]?.includes(key));
        return unknown.length ? `${label} (type ${raw.type}) has unknown field: ${unknown.join(", ")}` : undefined;
      })
    )
    .pipe(z.discriminatedUnion("type", [app, pat]));
};

const identitySchema = (name) => {
  const label = `Account ${name} identity`;
  const text = (key) => z.string(`${label} field ${key} must be a string`).optional();

  return objectOf(label)
    .pipe(onlyKeys(IDENTITY_KEYS, label))
    .pipe(
      z.object({
        kind: oneOf(IDENTITY_KINDS, `${label} kind`, (value) => `got: ${value}`).default("agent"),
        login: nonEmpty(`${label} field login must be a non-empty string`),
        displayName: text("displayName"),
        footerHost: text("footerHost"),
        commitName: text("commitName"),
        commitEmail: text("commitEmail")
      })
    );
};

function sameTargetType(githubValue, configured) {
  return String(githubValue ?? "").toLowerCase() === configured;
}

const entrySchema = (name) => {
  const label = `Account ${name}`;

  return objectOf(label)
    .pipe(
      stage((raw) => {
        const flat = FLAT_CREDENTIAL_KEYS.filter((key) => raw[key] !== undefined);
        return flat.length ? `${label} sets ${flat.join(", ")} directly on the entry; move them under a "credential" block` : undefined;
      })
    )
    .pipe(onlyKeys(ENTRY_KEYS, label))
    .pipe(
      stage((raw) =>
        raw.credential === undefined && raw.identity === undefined && raw.onMissingCredential === undefined
          ? `${label} needs a credential block, an identity block, or onMissingCredential`
          : undefined
      )
    )
    // Rejected rather than ignored, so the key can later gain a meaning here without
    // silently changing existing configs.
    .pipe(
      stage((raw) =>
        raw.credential !== undefined && raw.onMissingCredential !== undefined
          ? `${label} sets onMissingCredential next to a credential block; it only applies to entries without one`
          : undefined
      )
    )
    .pipe(
      z.object({
        // Case-insensitive on input, stored lowercase; GitHub's capitalised API values are
        // lowercased at each comparison via sameTargetType(). Checked on the raw value, so the
        // message can quote what the user wrote.
        targetType: z
          .unknown()
          .superRefine((raw, ctx) => {
            if (!["user", "organization"].includes(typeof raw === "string" ? raw.toLowerCase() : undefined)) {
              ctx.addIssue({ code: "custom", message: `${label} targetType must be user or organization, got ${JSON.stringify(raw)}` });
            }
          })
          .transform((raw) => raw.toLowerCase()),
        host: z.literal(SUPPORTED_HOST, `${label} host must be ${SUPPORTED_HOST}; other hosts are not supported yet`).default(SUPPORTED_HOST),
        accountId: numericId(`${label} field accountId must be a positive numeric ID`).transform(Number),
        credential: credentialSchema(name).optional(),
        identity: identitySchema(name).optional(),
        onMissingCredential: oneOf(MISSING_CREDENTIAL_POLICIES, `${label} onMissingCredential`).optional()
      })
    );
};

const parse = (schema, value) => {
  const result = schema.safeParse(value);

  if (!result.success) {
    fail(result.error.issues[0].message);
  }

  return result.data;
};

export function validateAccountEntry(name, rawEntry) {
  return parse(entrySchema(name), rawEntry);
}

const configSchema = objectOf("Config", "Config must be a JSON object")
  .pipe(
    stage((raw) =>
      raw.appId !== undefined || raw.privateKeyPath !== undefined
        ? "Config sets appId/privateKeyPath at the top level; move them under each App account's credential block"
        : undefined
    )
  )
  .pipe(z.looseObject({ accounts: objectOf("Config field accounts", "Config field accounts must be an object") }));

// The cross-field rules, over the accounts once each has been validated.
const crossFieldSchema = z.unknown().superRefine(({ defaultAccount, accounts }, ctx) => {
  const issue = (message) => ctx.addIssue({ code: "custom", message });

  if (!accounts[defaultAccount]) {
    return issue(`Default account is not allow-listed: ${defaultAccount}`);
  }

  // An installation belongs to an App, not to a key file, so --verify lists per appId;
  // one App under two key paths would make the second group's installations "unexpected".
  const keyPathByApp = new Map();

  for (const [name, { credential }] of Object.entries(accounts)) {
    if (credential?.type !== "app") {
      continue;
    }

    const known = keyPathByApp.get(credential.appId);

    if (known !== undefined && known !== credential.privateKeyPath) {
      return issue(`App ${credential.appId} has two privateKeyPath values (${known}, and ${credential.privateKeyPath} on ${name}); use one path per App`);
    }

    keyPathByApp.set(credential.appId, credential.privateKeyPath);
  }

  if (keyPathByApp.size > 0 && accounts[defaultAccount].credential?.type === "pat") {
    issue(`Default account must be app-typed while the config also has an app-typed account: ${defaultAccount}`);
  }
});

// A function, not a constant: SECRET_REDACTION_MODES is declared further down this file.
const topLevelSchema = () =>
  z.looseObject({
    onMissingCredential: oneOf(MISSING_CREDENTIAL_POLICIES, "Config field onMissingCredential").optional(),
    exitCodes: oneOf(EXIT_CODE_MODES, "Config field exitCodes").optional(),
    secretRedaction: oneOf(Object.keys(SECRET_REDACTION_MODES), "Config field secretRedaction").optional()
  });

export function validateConfig(config) {
  const top = parse(configSchema, config);
  const accounts = {};

  for (const [rawName, rawEntry] of Object.entries(top.accounts)) {
    const name = normalizeAccount(rawName);

    if (name !== rawName) {
      fail(`Account key must be normalized to lowercase: ${rawName}`);
    }

    accounts[name] = validateAccountEntry(name, rawEntry);
  }

  const defaultAccount = normalizeAccount(config.defaultAccount);

  parse(crossFieldSchema, { defaultAccount, accounts });

  const { onMissingCredential, exitCodes, secretRedaction } = parse(topLevelSchema(), config);

  return {
    defaultAccount,
    accounts,
    ...(onMissingCredential !== undefined && { onMissingCredential }),
    ...(exitCodes !== undefined && { exitCodes }),
    ...(secretRedaction !== undefined && { secretRedaction })
  };
}

// The no-credential policy for an owner the router holds no credential for: the entry's
// own value, else the top-level one, else block. Only an exact "machine" lets the
// machine's own gh/Git credential act, so a config that never set the key fails closed.
export function fallsBackToMachine(config, account) {
  return (account?.onMissingCredential ?? config.onMissingCredential) === "machine";
}

function blocked(message) {
  return Object.assign(new Error(message), { blocked: true });
}

export function readPatToken(account) {
  const label = account.name ? `PAT token for ${account.name}` : "PAT token";

  assertPrivateFile(account.tokenPath, label);

  const token = fs.readFileSync(account.tokenPath, "utf8").trim();

  if (!token.startsWith("github_pat_")) {
    fail(`${label} must be a fine-grained PAT (github_pat_...); classic and other token types are not supported`);
  }

  return token;
}

// An unparseable selector can still carry a real credential (`https://user:TOKEN@host/...`,
// `user:TOKEN@host/org/repo`, or a pasted `ghp_...` token), and the error that names it
// lands in stderr/logs. Each shape below is one way a secret hides in such a value; each
// secretRedaction mode is the set of shapes it replaces (docs/adr/0002). Userinfo is
// everything before the last `@` ahead of the first slash, which over-redacts rather than
// trusting `?`/`#` to end it. "whole-value" must stay just `everything`: no shape rule can
// tell a pasted token from a mistyped owner, so it is the only mode that cannot leak.
const REDACTED = "[redacted]";
const SECRET_SHAPES = {
  everything: () => REDACTED,
  urlUserinfo: (value) => value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\\]*@/i, `$1${REDACTED}@`),
  queryAndFragment: (value) => value.replace(/\?[^#]*/, `?${REDACTED}`).replace(/#[\s\S]*/, `#${REDACTED}`),
  schemelessUserinfo: (value) => (value.includes("://") ? value : value.replace(/^[^/]*@/, `${REDACTED}@`)),
  githubToken: (value) => value.replace(new RegExp(`${GITHUB_TOKEN_PREFIX}\\w+`, "gi"), REDACTED),
  // Not a secret shape: keeps an echoed value from writing terminal escapes or extra lines.
  controlCharacters: (value) => value.replace(/[\u0000-\u001f\u007f]/g, "?")
};
const SECRET_REDACTION_MODES = {
  "whole-value": ["everything"],
  detected: ["urlUserinfo", "queryAndFragment", "schemelessUserinfo", "githubToken", "controlCharacters"]
};

export function redactSecrets(value, mode = "whole-value") {
  // Trimmed like parseRepositoryOwner trims, so a leading space cannot dodge an anchored shape.
  return SECRET_REDACTION_MODES[mode].reduce((redacted, shape) => SECRET_SHAPES[shape](redacted), value.trim());
}

function resolveOwnerSelector(rawValue, label, secretRedaction) {
  if (!rawValue) {
    return null;
  }

  const owner = parseRepositoryOwner(rawValue);

  if (!owner) {
    failUnparseable(rawValue, label, secretRedaction);
  }

  return owner;
}

// --account and IDENTITY_ROUTER_ORG name the owner directly, so only a token-shaped value
// is unparseable; it fails here rather than being echoed by the allow-list error.
function resolveAccountSelector(rawValue, label, secretRedaction) {
  if (!rawValue) {
    return null;
  }

  const account = normalizeAccount(rawValue);

  if (TOKEN_SHAPED.test(account)) {
    failUnparseable(rawValue, label, secretRedaction);
  }

  return account;
}

function failUnparseable(rawValue, label, secretRedaction) {
  fail(`Could not parse a GitHub owner from ${label}: ${redactSecrets(rawValue, secretRedaction)}`);
}

// repositoryLabel names the repository selector in errors: callers that did not receive it
// as `--repo` (identity.mjs reads GH_REPO) pass what the user actually set.
export function resolveAccount(config, selectors = {}, { allowDefault = true, repositoryLabel = "--repo" } = {}) {
  const explicitAccount = resolveAccountSelector(selectors.account, "--account", config.secretRedaction);
  const repositoryOwner = resolveOwnerSelector(selectors.repository, repositoryLabel, config.secretRedaction);
  const remoteOwner = resolveOwnerSelector(selectors.remoteUrl, "remote URL", config.secretRedaction);
  const environmentAccount = resolveAccountSelector(selectors.environmentAccount, "IDENTITY_ROUTER_ORG", config.secretRedaction);
  const selected = explicitAccount
    ?? repositoryOwner
    ?? remoteOwner
    ?? environmentAccount
    ?? (allowDefault ? config.defaultAccount : null);

  if (!selected) {
    fail("No GitHub owner could be resolved from --repo, remote URL, or the environment");
  }

  if (!config.accounts[selected]) {
    if (fallsBackToMachine(config, null)) {
      return { name: selected, onMissingCredential: "machine" };
    }

    throw blocked(`GitHub account is not allow-listed: ${selected}`);
  }

  return { name: selected, ...config.accounts[selected] };
}

export function createAppJwt(appId, privateKey, now = Math.floor(Date.now() / 1000)) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = [
    encode({ alg: "RS256", typ: "JWT" }),
    encode({ iat: now - 60, exp: now + (9 * 60), iss: String(appId) })
  ].join(".");
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey);

  return `${unsigned}.${signature.toString("base64url")}`;
}

async function timedFetch(fetchImpl, url, bearerToken, options = {}) {
  try {
    return await fetchImpl(url, {
      ...options,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${bearerToken}`,
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "gh-identity-router",
        ...options.headers
      }
    });
  } catch (error) {
    if (error.name === "TimeoutError") {
      fail(`GitHub API request timed out after ${REQUEST_TIMEOUT_MS}ms: ${url}`);
    }
    throw error;
  }
}

async function githubRequest(fetchImpl, apiUrl, appJwt, pathname, options = {}) {
  const url = `${apiUrl}${pathname}`;
  const response = await timedFetch(fetchImpl, url, appJwt, options);

  if (!response.ok) {
    const body = await response.text();
    fail(`GitHub API request failed: ${response.status} ${response.statusText}${body ? `: ${body}` : ""}`);
  }

  return response;
}

export async function verifyPatAccount(name, account, { fetchImpl = fetch, apiUrl = DEFAULT_API_URL } = {}) {
  try {
    const token = readPatToken({ name, tokenPath: account.credential.tokenPath });
    const rateLimitResponse = await timedFetch(fetchImpl, `${apiUrl}/rate_limit`, token);

    if (!rateLimitResponse.ok) {
      return {
        name,
        ok: false,
        reason: rateLimitResponse.status === 401
          ? "token is invalid or expired"
          : `token liveness check failed: ${rateLimitResponse.status} ${rateLimitResponse.statusText}`
      };
    }

    const ownerPath = account.targetType === "organization" ? `/orgs/${name}` : `/users/${name}`;
    const ownerResponse = await timedFetch(fetchImpl, `${apiUrl}${ownerPath}`, token);

    if (!ownerResponse.ok) {
      return {
        name,
        ok: false,
        reason: `owner lookup failed: ${ownerResponse.status} ${ownerResponse.statusText}`
      };
    }

    const owner = await ownerResponse.json();

    if (Number(owner.id) !== account.accountId || !sameTargetType(owner.type, account.targetType)) {
      return { name, ok: false, reason: `owner metadata does not match ${name}` };
    }

    // A PAT acts as whoever owns it, which may not be the resource owner: when the entry
    // declares a login, the token must belong to exactly that account.
    if (account.identity) {
      const userResponse = await timedFetch(fetchImpl, `${apiUrl}/user`, token);

      if (!userResponse.ok) {
        return { name, ok: false, reason: `acting login lookup failed: ${userResponse.status} ${userResponse.statusText}` };
      }

      const actingLogin = String((await userResponse.json()).login ?? "");

      if (actingLogin.toLowerCase() !== account.identity.login.toLowerCase()) {
        return { name, ok: false, reason: `token acts as ${actingLogin}, not the declared identity.login ${account.identity.login}` };
      }
    }

    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function mintInstallationToken({
  account,
  privateKey,
  fetchImpl = fetch,
  apiUrl = DEFAULT_API_URL,
  repositories,
  permissions
}) {
  const { appId, installationId } = account.credential;
  const appJwt = createAppJwt(appId, privateKey);
  const installationResponse = await githubRequest(
    fetchImpl,
    apiUrl,
    appJwt,
    `/app/installations/${installationId}`
  );
  const installation = await installationResponse.json();
  const actualLogin = normalizeAccount(installation.account?.login ?? "");

  if (Number(installation.account?.id) !== account.accountId) {
    fail(`Installation ${installationId} account ID does not match ${account.name}`);
  }

  if (actualLogin !== account.name) {
    fail(`Installation ${installationId} belongs to ${actualLogin}, not ${account.name}`);
  }

  if (!sameTargetType(installation.target_type, account.targetType)) {
    fail(`Installation ${installationId} target type does not match ${account.name}`);
  }

  if (installation.suspended_at) {
    fail(`Installation ${installationId} for ${account.name} is suspended`);
  }

  const scope = {};

  if (repositories) {
    scope.repositories = repositories;
  }

  if (permissions) {
    scope.permissions = permissions;
  }

  const tokenResponse = await githubRequest(
    fetchImpl,
    apiUrl,
    appJwt,
    `/app/installations/${installationId}/access_tokens`,
    Object.keys(scope).length
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope) }
      : { method: "POST" }
  );
  const tokenData = await tokenResponse.json();

  if (!tokenData.token) {
    fail("GitHub response did not contain an installation token");
  }

  return tokenData.token;
}

export function classifyInstallations(config, installations) {
  const appAccounts = Object.entries(config.accounts).filter(([, entry]) => entry.credential?.type === "app");
  const configuredById = new Map(
    appAccounts.map(([name, entry]) => [entry.credential.installationId, { name, ...entry }])
  );
  const seen = new Set();
  const valid = [];
  const problems = [];
  const unexpected = [];

  for (const installation of installations) {
    const configured = configuredById.get(Number(installation.id));

    if (!configured) {
      unexpected.push(installation);
      continue;
    }

    seen.add(configured.name);
    const login = String(installation.account?.login ?? "").toLowerCase();
    const mismatch = Number(installation.account?.id) !== configured.accountId
      || login !== configured.name
      || !sameTargetType(installation.target_type, configured.targetType);

    if (mismatch) {
      problems.push({ name: configured.name, reason: "installation metadata mismatch" });
    } else if (installation.suspended_at) {
      problems.push({ name: configured.name, reason: "installation is suspended" });
    } else {
      valid.push(configured.name);
    }
  }

  for (const [name] of appAccounts) {
    if (!seen.has(name)) {
      problems.push({ name, reason: "configured installation was not returned by GitHub" });
    }
  }

  return { valid, problems, unexpected };
}

export async function listAppInstallations({
  appConfig,
  privateKey,
  fetchImpl = fetch,
  apiUrl = DEFAULT_API_URL
}) {
  const appJwt = createAppJwt(appConfig.appId, privateKey);
  const installations = [];

  for (let page = 1; ; page += 1) {
    const response = await githubRequest(
      fetchImpl,
      apiUrl,
      appJwt,
      `/app/installations?per_page=100&page=${page}`
    );
    const pageItems = await response.json();

    if (!Array.isArray(pageItems)) {
      fail("GitHub installations response was not an array");
    }

    installations.push(...pageItems);

    if (pageItems.length < 100) {
      break;
    }
  }

  return installations;
}

// Each App entry carries its own appId/privateKeyPath, so installations are listed and
// classified once per distinct appId (validateConfig guarantees one key path per App) —
// an installation only means something against the App that owns it.
export async function verifyInstallations({
  config,
  fetchImpl = fetch,
  apiUrl = DEFAULT_API_URL,
  loadKey = loadPrivateKey
}) {
  const appGroups = new Map();
  const patAccounts = [];

  for (const [name, entry] of Object.entries(config.accounts)) {
    if (entry.credential?.type === "app") {
      const { appId, privateKeyPath } = entry.credential;

      appGroups.set(appId, { appId, privateKeyPath, accounts: { ...appGroups.get(appId)?.accounts, [name]: entry } });
    } else if (entry.credential?.type === "pat") {
      patAccounts.push([name, entry]);
    }
  }

  const valid = [];
  const problems = [];
  const unexpected = [];

  for (const { appId, privateKeyPath, accounts } of appGroups.values()) {
    const installations = await listAppInstallations({
      appConfig: { appId, privateKeyPath },
      privateKey: loadKey(privateKeyPath),
      fetchImpl,
      apiUrl
    });
    const classification = classifyInstallations({ accounts }, installations);

    valid.push(...classification.valid);
    problems.push(...classification.problems);
    unexpected.push(...classification.unexpected);
  }

  const patResults = await Promise.all(
    patAccounts.map(([name, entry]) => verifyPatAccount(name, entry, { fetchImpl, apiUrl }))
  );

  for (const result of patResults) {
    if (result.ok) {
      valid.push(result.name);
    } else {
      problems.push({ name: result.name, reason: result.reason });
    }
  }

  return { valid, problems, unexpected };
}

export function parseRepositoriesArgument(value) {
  const repositories = value.split(",").map((entry) => entry.trim()).filter(Boolean);

  if (repositories.length === 0) {
    fail(`--repositories must list at least one repository name: ${value}`);
  }

  return repositories;
}

export function parsePermissionsArgument(value) {
  const permissions = {};
  const entries = value.split(",").map((item) => item.trim()).filter(Boolean);

  if (entries.length === 0) {
    fail(`--permissions must list at least one key=value pair: ${value}`);
  }

  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    const key = separatorIndex > 0 ? entry.slice(0, separatorIndex).trim() : "";
    const permissionValue = separatorIndex > 0 ? entry.slice(separatorIndex + 1).trim() : "";

    if (!key || !permissionValue) {
      fail(`Invalid --permissions entry (expected key=value): ${entry}`);
    }

    permissions[key] = permissionValue;
  }

  return permissions;
}

export function parseArguments(argv) {
  const result = { verify: false, discoverInstallations: false };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--verify") {
      result.verify = true;
    } else if (argument === "--discover-installations") {
      result.discoverInstallations = true;
    } else if (argument === "--repositories") {
      const value = argv[index + 1];

      if (!value) {
        fail(`Missing value for ${argument}`);
      }

      result.repositories = parseRepositoriesArgument(value);
      index += 1;
    } else if (argument === "--permissions") {
      const value = argv[index + 1];

      if (!value) {
        fail(`Missing value for ${argument}`);
      }

      result.permissions = parsePermissionsArgument(value);
      index += 1;
    } else if (["--org", "--account", "--repo", "--remote-url", "--repo-label"].includes(argument)) {
      const value = argv[index + 1];

      if (!value) {
        fail(`Missing value for ${argument}`);
      }

      const key = {
        "--org": "account",
        "--account": "account",
        "--repo": "repository",
        "--remote-url": "remoteUrl",
        "--repo-label": "repositoryLabel"
      }[argument];
      result[key] = value;
      index += 1;
    } else {
      fail(`Unknown argument: ${argument}`);
    }
  }

  return result;
}

function readJsonConfig(configPath) {
  let rawConfig;

  try {
    rawConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    fail(`Failed to read config ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
  }

  return rawConfig;
}

// The one place that knows where the config lives; the identity check reads the same file.
export function loadRawConfig(env = process.env) {
  const configPath = env.IDENTITY_ROUTER_CONFIG
    ?? path.join(os.homedir(), ".config", "gh-identity-router", "config.json");
  const rawConfig = readJsonConfig(configPath);

  assertPrivateFile(configPath, "Config file");

  return rawConfig;
}

function readPrivateKey(privateKeyPath) {
  try {
    return fs.readFileSync(privateKeyPath, "utf8");
  } catch (error) {
    fail(`Failed to read private key: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function loadPrivateKey(privateKeyPath) {
  assertPrivateFile(privateKeyPath, "Private key");

  return readPrivateKey(privateKeyPath);
}

// No credential, policy machine: nothing to mint, and the wrappers key off this code to
// let the machine's own gh/Git credential act instead of failing. Internal to the
// wrappers; a gh caller never sees it.
export const EXIT_NO_CREDENTIAL = 3;
// No credential, policy block. 5 is outside gh's documented exit codes; under
// exitCodes: "gh" it folds into gh's 4 ("requires authentication").
export const EXIT_BLOCKED = 5;
export const EXIT_BLOCKED_GH = 4;

async function main() {
  const args = parseArguments(process.argv.slice(2));
  const rawConfig = loadRawConfig(process.env);

  if (args.discoverInstallations) {
    const appConfig = validateAppConfig(rawConfig);
    const privateKey = loadPrivateKey(appConfig.privateKeyPath);
    const installations = await listAppInstallations({ appConfig, privateKey });
    const header = [
      "LOGIN",
      "ACCOUNT_ID",
      "INSTALLATION_ID",
      "TARGET_TYPE",
      "REPOSITORY_SELECTION",
      "STATE"
    ];
    process.stdout.write(`${header.join("\t")}\n`);

    for (const installation of installations.sort((left, right) => {
      return String(left.account?.login ?? "").localeCompare(String(right.account?.login ?? ""));
    })) {
      const row = [
        installation.account?.login ?? "unknown",
        installation.account?.id ?? "unknown",
        installation.id ?? "unknown",
        installation.target_type ?? "unknown",
        installation.repository_selection ?? "unknown",
        installation.suspended_at ? "suspended" : "active"
      ];
      process.stdout.write(`${row.join("\t")}\n`);
    }

    return;
  }

  const config = validateConfig(rawConfig);

  if (args.verify) {
    const result = await verifyInstallations({ config });

    for (const name of result.valid.sort()) {
      process.stdout.write(`OK ${name}\n`);
    }

    for (const problem of result.problems) {
      process.stdout.write(`ERROR ${problem.name}: ${problem.reason}\n`);
    }

    for (const installation of result.unexpected) {
      const login = installation.account?.login ?? "unknown";
      process.stdout.write(`ERROR unexpected installation: ${login} (${installation.id})\n`);
    }

    if (result.problems.length || result.unexpected.length) {
      process.exitCode = 1;
    }

    return;
  }

  try {
    await printToken(config, args);
  } catch (error) {
    if (error.blocked) {
      error.exitCode = config.exitCodes === "gh" ? EXIT_BLOCKED_GH : EXIT_BLOCKED;
    }

    throw error;
  }
}

async function printToken(config, { repositoryLabel, ...args }) {
  // The wrappers pass --repo-label so the error names what the user set (GH_REPO, Git's
  // credential path), since under whole-value redaction the label is all they get.
  const account = resolveAccount(config, {
    ...args,
    environmentAccount: process.env.IDENTITY_ROUTER_ORG
  }, { repositoryLabel });

  if (!account.credential) {
    if (!fallsBackToMachine(config, account)) {
      throw blocked(`Account ${account.name} has no credential block and onMissingCredential is block; add a credential block or set onMissingCredential: machine`);
    }

    throw Object.assign(
      new Error(`Account ${account.name} has no credential block (onMissingCredential: machine); no token minted`),
      { exitCode: EXIT_NO_CREDENTIAL }
    );
  }

  const { credential } = account;

  if (credential.type === "pat" && (args.repositories || args.permissions)) {
    fail(`Account ${account.name} is pat-typed; --repositories/--permissions only narrow an App installation token`);
  }

  const token = credential.type === "pat"
    ? readPatToken({ name: account.name, tokenPath: credential.tokenPath })
    : await mintInstallationToken({
      account,
      privateKey: loadPrivateKey(credential.privateKeyPath),
      repositories: args.repositories,
      permissions: args.permissions
    });
  process.stdout.write(token);
}

if (isMainModule(import.meta.url)) {
  const nodeVersionError = checkNodeVersion(process.versions.node);

  if (nodeVersionError) {
    process.stderr.write(`${nodeVersionError}\n`);
    process.exit(1);
  }

  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error.exitCode ?? 1;
  });
}
