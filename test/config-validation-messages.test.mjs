// Pins the exact text and the first-error order of config validation, so a refactor (a
// TypeScript port, a schema library) cannot change what users see without a test failing.
// Every expected string below is written out by hand, not derived from the source; the
// other test files match fragments with regexes, this one uses strict string equality.
//
// A PR that changes a message updates its row here in the same change.
//
// Two `got` formats exist and are pinned as they are:
//   - raw value:    `credential type must be app or pat, got: ssh`, `identity kind ... got: robot`
//   - JSON-quoted:  `targetType must be user or organization, got "Enterprise"`, and every
//                   requireEnum message (onMissingCredential, exitCodes, secretRedaction)
import assert from "node:assert/strict";
import test from "node:test";

import { validateAccountEntry, validateAppConfig, validateConfig } from "../src/multi-account-token.mjs";

const pat = { type: "pat", tokenPath: "/t" };
const base = { accountId: 1, targetType: "user", credential: pat };

function assertMessages(table, validate) {
  for (const [label, input, message] of table) {
    assert.throws(() => validate(input), { name: "Error", message }, label);
  }
}

// A placeholder no GitHub login can have, so it reads as a template slot in every message.
const entry = (input) => validateAccountEntry("<account_name>", input);

// ---------------------------------------------------------------------------------------
// Message text: one row per template (and per field interpolated into one).
// ---------------------------------------------------------------------------------------

test("validateAppConfig messages are pinned verbatim", () => {
  assertMessages(
    [
      ["null", null, "Config must be a JSON object"],
      ["array", [], "Config must be a JSON object"],
      ["appId missing", { privateKeyPath: "/k" }, "Config field appId must be a positive numeric ID"],
      ["appId not numeric", { appId: "abc", privateKeyPath: "/k" }, "Config field appId must be a positive numeric ID"],
      ["privateKeyPath missing", { appId: 1 }, "Config field privateKeyPath must be a non-empty path"],
      ["privateKeyPath not a string", { appId: 1, privateKeyPath: 5 }, "Config field privateKeyPath must be a non-empty path"]
    ],
    validateAppConfig
  );
});

test("validateAccountEntry messages are pinned verbatim", () => {
  assertMessages(
    [
      ["entry null", null, "Account <account_name> must be an object"],
      ["entry array", [], "Account <account_name> must be an object"],
      // Fixed order (type, installationId, tokenPath), whatever order the input has them in.
      [
        "flat keys, input order reversed",
        { ...base, credential: undefined, tokenPath: "/t", installationId: 1, type: "pat" },
        'Account <account_name> sets type, installationId, tokenPath directly on the entry; move them under a "credential" block'
      ],
      ["flat key, one", { ...base, tokenPath: "/t" }, 'Account <account_name> sets tokenPath directly on the entry; move them under a "credential" block'],
      // Input order, not sorted.
      ["unknown keys", { ...base, zeta: 1, alpha: 2 }, "Account <account_name> has unknown field: zeta, alpha"],
      [
        "no block at all",
        { accountId: 1, targetType: "user" },
        "Account <account_name> needs a credential block, an identity block, or onMissingCredential"
      ],
      [
        "policy next to a credential",
        { ...base, onMissingCredential: "block" },
        "Account <account_name> sets onMissingCredential next to a credential block; it only applies to entries without one"
      ],
      // targetType prints JSON.stringify of the raw value.
      ["targetType wrong case value", { ...base, targetType: "Enterprise" }, 'Account <account_name> targetType must be user or organization, got "Enterprise"'],
      ["targetType missing", { accountId: 1, credential: pat }, "Account <account_name> targetType must be user or organization, got undefined"],
      ["targetType number", { ...base, targetType: 5 }, "Account <account_name> targetType must be user or organization, got 5"],
      ["targetType null", { ...base, targetType: null }, "Account <account_name> targetType must be user or organization, got null"],
      ["host", { ...base, host: "ghe.example.test" }, "Account <account_name> host must be github.com; other hosts are not supported yet"],
      ["accountId missing", { targetType: "user", credential: pat }, "Account <account_name> field accountId must be a positive numeric ID"],
      ["accountId zero", { ...base, accountId: 0 }, "Account <account_name> field accountId must be a positive numeric ID"],
      ["accountId not numeric", { ...base, accountId: "abc" }, "Account <account_name> field accountId must be a positive numeric ID"],
      ["credential not an object", { ...base, credential: "pat" }, "Account <account_name> credential must be an object"],
      ["credential array", { ...base, credential: [] }, "Account <account_name> credential must be an object"],
      // Raw value after `got:`, not JSON-quoted.
      ["credential type unknown", { ...base, credential: { type: "ssh" } }, "Account <account_name> credential type must be app or pat, got: ssh"],
      ["credential type missing", { ...base, credential: {} }, "Account <account_name> credential type must be app or pat, got: undefined"],
      ["credential type wrong case", { ...base, credential: { type: "PAT" } }, "Account <account_name> credential type must be app or pat, got: PAT"],
      [
        "app credential unknown key",
        { ...base, credential: { type: "app", appId: 1, privateKeyPath: "/k", installationId: 2, tokenPath: "/x" } },
        "Account <account_name> credential (type app) has unknown field: tokenPath"
      ],
      [
        "pat credential unknown keys",
        { ...base, credential: { ...pat, zeta: 1, installationId: 2 } },
        "Account <account_name> credential (type pat) has unknown field: zeta, installationId"
      ],
      ["pat tokenPath missing", { ...base, credential: { type: "pat" } }, "Account <account_name> credential field tokenPath must be a non-empty string"],
      ["pat tokenPath empty", { ...base, credential: { type: "pat", tokenPath: "" } }, "Account <account_name> credential field tokenPath must be a non-empty string"],
      ["app appId missing", { ...base, credential: { type: "app" } }, "Account <account_name> credential field appId must be a positive numeric ID"],
      [
        "app privateKeyPath missing",
        { ...base, credential: { type: "app", appId: 1 } },
        "Account <account_name> credential field privateKeyPath must be a non-empty string"
      ],
      [
        "app installationId missing",
        { ...base, credential: { type: "app", appId: 1, privateKeyPath: "/k" } },
        "Account <account_name> credential field installationId must be a positive numeric ID"
      ],
      ["identity not an object", { ...base, identity: "bot" }, "Account <account_name> identity must be an object"],
      ["identity array", { ...base, identity: [] }, "Account <account_name> identity must be an object"],
      ["identity unknown keys", { ...base, identity: { login: "a", zeta: 1, alpha: 2 } }, "Account <account_name> identity has unknown field: zeta, alpha"],
      // Raw value after `got:`, not JSON-quoted.
      ["identity kind unknown", { ...base, identity: { login: "a", kind: "robot" } }, "Account <account_name> identity kind must be agent or human, got: robot"],
      ["identity kind wrong case", { ...base, identity: { login: "a", kind: "Agent" } }, "Account <account_name> identity kind must be agent or human, got: Agent"],
      ["identity kind null", { ...base, identity: { login: "a", kind: null } }, "Account <account_name> identity kind must be agent or human, got: null"],
      ["identity login missing", { ...base, identity: {} }, "Account <account_name> identity field login must be a non-empty string"],
      ["identity login empty", { ...base, identity: { login: "" } }, "Account <account_name> identity field login must be a non-empty string"],
      ["identity displayName", { ...base, identity: { login: "a", displayName: 5 } }, "Account <account_name> identity field displayName must be a string"],
      ["identity footerHost", { ...base, identity: { login: "a", footerHost: 5 } }, "Account <account_name> identity field footerHost must be a string"],
      ["identity commitName", { ...base, identity: { login: "a", commitName: 5 } }, "Account <account_name> identity field commitName must be a string"],
      ["identity commitEmail", { ...base, identity: { login: "a", commitEmail: 5 } }, "Account <account_name> identity field commitEmail must be a string"],
      // requireEnum prints JSON.stringify of the raw value.
      [
        "entry onMissingCredential wrong case",
        { accountId: 1, targetType: "user", identity: { login: "a" }, onMissingCredential: "Machine" },
        'Account <account_name> onMissingCredential must be machine or block, got "Machine"'
      ],
      [
        "entry onMissingCredential null",
        { accountId: 1, targetType: "user", identity: { login: "a" }, onMissingCredential: null },
        "Account <account_name> onMissingCredential must be machine or block, got null"
      ]
    ],
    entry
  );
});

test("validateConfig messages are pinned verbatim", () => {
  const config = (overrides) => ({ defaultAccount: "a", accounts: { a: base }, ...overrides });
  const app = (appId, privateKeyPath) => ({
    accountId: 2,
    targetType: "organization",
    credential: { type: "app", appId, privateKeyPath, installationId: 3 }
  });

  assertMessages(
    [
      ["config null", null, "Config must be a JSON object"],
      ["config array", [], "Config must be a JSON object"],
      [
        "top-level appId",
        config({ appId: 1 }),
        "Config sets appId/privateKeyPath at the top level; move them under each App account's credential block"
      ],
      [
        "top-level privateKeyPath",
        config({ privateKeyPath: "/k" }),
        "Config sets appId/privateKeyPath at the top level; move them under each App account's credential block"
      ],
      ["unknown top-level key", config({ exitcodes: "gh" }), "Config has unknown field: exitcodes"],
      ["unknown top-level keys", config({ typo: 1, exitcodes: "gh" }), "Config has unknown field: typo, exitcodes"],
      ["accounts missing", { defaultAccount: "a" }, "Config field accounts must be an object"],
      ["accounts array", config({ accounts: [] }), "Config field accounts must be an object"],
      ["account key empty", config({ accounts: { "": base } }), "Account name must be a non-empty string"],
      ["defaultAccount missing", { accounts: { a: base } }, "Config field defaultAccount must be a non-empty string"],
      ["defaultAccount not a string", config({ defaultAccount: 5 }), "Config field defaultAccount must be a non-empty string"],
      ["defaultAccount blank", config({ defaultAccount: "  " }), "Config field defaultAccount must be a non-empty string"],
      ["account key not lowercase", config({ accounts: { Example: base } }), "Account key must be normalized to lowercase: Example"],
      // The default is trimmed and lowercased before it is looked up and printed.
      ["default not allow-listed", config({ defaultAccount: " Nope " }), "Default account is not allow-listed: nope"],
      [
        "one App, two key paths",
        config({ accounts: { a: app(7, "/k1"), b: app(7, "/k2") } }),
        "App 7 has two privateKeyPath values (/k1, and /k2 on b); use one path per App"
      ],
      [
        "pat default beside an app account",
        config({ defaultAccount: "p", accounts: { a: app(7, "/k"), p: base } }),
        "Default account must be app-typed while the config also has an app-typed account: p"
      ],
      // The entry's own message passes through unchanged, so it is pinned above, not here.
      ["entry error propagates", config({ accounts: { a: null } }), "Account a must be an object"],
      ["top-level onMissingCredential", config({ onMissingCredential: "x" }), 'Config field onMissingCredential must be machine or block, got "x"'],
      ["exitCodes", config({ exitCodes: "GH" }), 'Config field exitCodes must be distinct or gh, got "GH"'],
      ["exitCodes not a string", config({ exitCodes: false }), "Config field exitCodes must be distinct or gh, got false"],
      ["secretRedaction", config({ secretRedaction: "x" }), 'Config field secretRedaction must be whole-value or detected, got "x"']
    ],
    validateConfig
  );
});

// ---------------------------------------------------------------------------------------
// First-error order: each row has two faults and names the one that must be reported.
// ---------------------------------------------------------------------------------------

// Order today: object, flat keys, unknown keys, "needs a block", "onMissingCredential next
// to a credential block", targetType, host, accountId, credential, identity,
// onMissingCredential. Two adjacent pairs cannot be written as a two-fault input and have
// no row: "not an object" has no keys to carry a second fault, and "needs a block" (no
// credential, no identity, no policy) excludes "policy next to a credential" (a credential
// and a policy). Each of those two is pinned against the next check down instead.
test("validateAccountEntry reports the earlier of two faults first", () => {
  const badTarget = { targetType: "x" };

  assertMessages(
    [
      [
        "flat keys before unknown keys",
        { ...base, credential: undefined, type: "pat", typo: 1 },
        'Account <account_name> sets type directly on the entry; move them under a "credential" block'
      ],
      ["unknown keys before needs-a-block", { accountId: 1, targetType: "user", typo: 1 }, "Account <account_name> has unknown field: typo"],
      [
        "needs-a-block before targetType",
        { accountId: 1, ...badTarget },
        "Account <account_name> needs a credential block, an identity block, or onMissingCredential"
      ],
      [
        "policy-next-to-credential before targetType",
        { ...base, ...badTarget, onMissingCredential: "block" },
        "Account <account_name> sets onMissingCredential next to a credential block; it only applies to entries without one"
      ],
      ["targetType before host", { ...base, ...badTarget, host: "h" }, 'Account <account_name> targetType must be user or organization, got "x"'],
      ["host before accountId", { ...base, accountId: 0, host: "h" }, "Account <account_name> host must be github.com; other hosts are not supported yet"],
      ["accountId before credential", { ...base, accountId: 0, credential: {} }, "Account <account_name> field accountId must be a positive numeric ID"],
      ["credential before identity", { ...base, credential: {}, identity: {} }, "Account <account_name> credential type must be app or pat, got: undefined"],
      [
        "identity before onMissingCredential",
        { accountId: 1, targetType: "user", identity: {}, onMissingCredential: "x" },
        "Account <account_name> identity field login must be a non-empty string"
      ]
    ],
    entry
  );
});

// Inside a credential: type, unknown keys, then fields (app: appId, privateKeyPath,
// installationId). Inside an identity: unknown keys, kind, login, then the optional string
// fields in the order displayName, footerHost, commitName, commitEmail. The inputs list
// their keys in the reverse of the check order, so key order in the input cannot explain
// a pass.
test("validateAccountEntry reports the earlier fault first inside a credential and an identity", () => {
  const withCredential = (credential) => ({ ...base, credential });
  const withIdentity = (identity) => ({ ...base, identity });

  assertMessages(
    [
      ["credential: type before unknown keys", withCredential({ typo: 1, type: "ssh" }), "Account <account_name> credential type must be app or pat, got: ssh"],
      [
        "credential: unknown keys before fields",
        withCredential({ typo: 1, type: "pat" }),
        "Account <account_name> credential (type pat) has unknown field: typo"
      ],
      ["credential: appId before privateKeyPath", withCredential({ type: "app" }), "Account <account_name> credential field appId must be a positive numeric ID"],
      [
        "credential: privateKeyPath before installationId",
        withCredential({ type: "app", appId: 1 }),
        "Account <account_name> credential field privateKeyPath must be a non-empty string"
      ],
      [
        "identity: unknown keys before kind",
        withIdentity({ kind: "robot", typo: 1 }),
        "Account <account_name> identity has unknown field: typo"
      ],
      ["identity: kind before login", withIdentity({ kind: "robot" }), "Account <account_name> identity kind must be agent or human, got: robot"],
      ["identity: login before string fields", withIdentity({ displayName: 5 }), "Account <account_name> identity field login must be a non-empty string"],
      [
        "identity: displayName before footerHost",
        withIdentity({ login: "a", footerHost: 5, displayName: 5 }),
        "Account <account_name> identity field displayName must be a string"
      ],
      [
        "identity: footerHost before commitName",
        withIdentity({ login: "a", commitName: 5, footerHost: 5 }),
        "Account <account_name> identity field footerHost must be a string"
      ],
      [
        "identity: commitName before commitEmail",
        withIdentity({ login: "a", commitEmail: 5, commitName: 5 }),
        "Account <account_name> identity field commitName must be a string"
      ]
    ],
    entry
  );
});

// validateConfig's own checks, in order: object, top-level appId/privateKeyPath, accounts
// is an object, then each account in insertion order (key normalised, then the entry),
// default account, one key path per App, default account not a PAT beside an App account,
// then onMissingCredential, exitCodes, secretRedaction.
test("validateConfig reports the earlier of two faults first", () => {
  const app = (privateKeyPath) => ({
    accountId: 2,
    targetType: "organization",
    credential: { type: "app", appId: 7, privateKeyPath, installationId: 3 }
  });
  const twoKeyPaths = { a: app("/k1"), b: app("/k2") };
  const patBesideApp = { a: app("/k1"), p: base };

  assertMessages(
    [
      [
        "top-level appId before accounts",
        { appId: 1, defaultAccount: "a" },
        "Config sets appId/privateKeyPath at the top level; move them under each App account's credential block"
      ],
      ["unknown top-level key before accounts", { exitcodes: "gh" }, "Config has unknown field: exitcodes"],
      ["accounts type before the account name", { accounts: [] }, "Config field accounts must be an object"],
      ["key normalisation before the entry", { defaultAccount: "a", accounts: { Ex: null } }, "Account key must be normalized to lowercase: Ex"],
      ["entry before the default account", { defaultAccount: "nope", accounts: { a: null } }, "Account a must be an object"],
      [
        "first account in insertion order",
        { defaultAccount: "a", accounts: { a: { accountId: 0 }, b: null } },
        "Account a needs a credential block, an identity block, or onMissingCredential"
      ],
      ["default allow-list before key paths", { defaultAccount: "nope", accounts: twoKeyPaths }, "Default account is not allow-listed: nope"],
      [
        "key paths before pat default",
        { defaultAccount: "p", accounts: { ...twoKeyPaths, p: base } },
        "App 7 has two privateKeyPath values (/k1, and /k2 on b); use one path per App"
      ],
      [
        "pat default before onMissingCredential",
        { defaultAccount: "p", accounts: patBesideApp, onMissingCredential: "x" },
        "Default account must be app-typed while the config also has an app-typed account: p"
      ],
      [
        "onMissingCredential before exitCodes",
        { defaultAccount: "a", accounts: { a: base }, exitCodes: "x", onMissingCredential: "x" },
        'Config field onMissingCredential must be machine or block, got "x"'
      ],
      [
        "exitCodes before secretRedaction",
        { defaultAccount: "a", accounts: { a: base }, secretRedaction: "x", exitCodes: "x" },
        'Config field exitCodes must be distinct or gh, got "x"'
      ]
    ],
    validateConfig
  );
});
