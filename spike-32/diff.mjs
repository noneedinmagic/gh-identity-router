// SPIKE ONLY, not for merge. Differential check: run one corpus through the v0.1
// validators (baseline.mjs, a verbatim copy of main's src/multi-account-token.mjs) and the
// zod prototype in src/, and compare the full error string or the accepted output.
//   node spike-32/diff.mjs          summary
//   node spike-32/diff.mjs --all    also list every difference
import { isDeepStrictEqual } from "node:util";
import * as v01 from "./baseline.mjs";
import * as proto from "../src/multi-account-token.mjs";

const run = (impl, item) => {
  try {
    return { ok: true, value: item.kind === "entry" ? impl.validateAccountEntry(item.name ?? "acct", item.input) : impl.validateConfig(item.input) };
  } catch (error) {
    return { ok: false, message: error.message };
  }
};

const same = (a, b) => a.ok === b.ok && (a.ok ? isDeepStrictEqual(a.value, b.value) : a.message === b.message);
const show = (r) => (r.ok ? `ACCEPT ${JSON.stringify(r.value)}` : `REJECT ${r.message}`);
const clone = (value) => structuredClone(value);

// ---- single faults: one item per message site / accepted shape -------------------------
const app = { type: "app", appId: 1, privateKeyPath: "/k", installationId: 2 };
const pat = { type: "pat", tokenPath: "/t" };
const identity = { login: "bot", displayName: "Bot" };
const baseEntry = () => ({ accountId: 12, targetType: "organization", credential: clone(app), identity: clone(identity) });
const withEntry = (patch) => ({ ...baseEntry(), ...patch });
const without = (...keys) => { const e = baseEntry(); keys.forEach((k) => delete e[k]); return e; };
const cred = (credential) => withEntry({ credential });
const ident = (identity) => withEntry({ identity });

const E = (site, input) => ({ kind: "entry", site, input });
const entries = [
  E("entry: valid app+identity", baseEntry()),
  E("entry: valid pat", { accountId: 1, targetType: "user", credential: clone(pat) }),
  E("entry: identity only", { accountId: 1, targetType: "user", identity: { login: "a" } }),
  E("entry: bare policy", { accountId: 1, targetType: "user", onMissingCredential: "block" }),
  E("entry: not an object (null)", null), E("entry: not an object (array)", []), E("entry: not an object (string)", "x"),
  E("entry: flat type", withEntry({ type: "pat" })), E("entry: flat all three", withEntry({ type: "pat", installationId: 1, tokenPath: "/x" })),
  E("entry: unknown key", withEntry({ bogus: 1 })), E("entry: two unknown keys", withEntry({ b: 1, a: 2 })),
  E("entry: neither block", without("credential", "identity")),
  E("entry: policy next to credential", withEntry({ onMissingCredential: "machine" })),
  E("entry: targetType missing", without("targetType")), E("entry: targetType number", withEntry({ targetType: 5 })),
  E("entry: targetType Enterprise", withEntry({ targetType: "Enterprise" })), E("entry: targetType ORGANIZATION (accepted)", withEntry({ targetType: "ORGANIZATION" })),
  E("entry: targetType null", withEntry({ targetType: null })),
  E("entry: host other", withEntry({ host: "ghe.example.test" })), E("entry: host null", withEntry({ host: null })), E("entry: host github.com", withEntry({ host: "github.com" })),
  E("entry: accountId missing", without("accountId")), E("entry: accountId abc", withEntry({ accountId: "abc" })), E("entry: accountId 0", withEntry({ accountId: 0 })),
  E("entry: accountId \"0\" (v0.1 accepts)", withEntry({ accountId: "0" })), E("entry: accountId 1.5", withEntry({ accountId: 1.5 })), E("entry: accountId -1", withEntry({ accountId: -1 })),
  E("entry: accountId \"007\"", withEntry({ accountId: "007" })), E("entry: accountId [7] (v0.1 accepts)", withEntry({ accountId: [7] })), E("entry: accountId true", withEntry({ accountId: true })),
  E("entry: accountId {}", withEntry({ accountId: {} })),
  E("cred: null", cred(null)), E("cred: array", cred([])), E("cred: string", cred("x")), E("cred: {}", cred({})),
  E("cred: type ssh", cred({ ...app, type: "ssh" })), E("cred: type 5", cred({ ...app, type: 5 })), E("cred: type null", cred({ ...app, type: null })),
  E("cred: type [\"app\"] (v0.1 accepts)", cred({ ...app, type: ["app"] })), E("cred: type [\"pat\"]", cred({ ...pat, type: ["pat"] })),
  E("cred: app + tokenPath", cred({ ...app, tokenPath: "/x" })), E("cred: pat + installationId", cred({ ...pat, installationId: 9 })), E("cred: two unknown keys", cred({ ...app, z: 1, y: 2 })),
  E("cred: pat tokenPath missing", cred({ type: "pat" })), E("cred: pat tokenPath empty", cred({ type: "pat", tokenPath: "" })), E("cred: pat tokenPath 5", cred({ type: "pat", tokenPath: 5 })),
  E("cred: app appId missing", cred({ ...app, appId: undefined })), E("cred: app appId abc", cred({ ...app, appId: "abc" })), E("cred: app appId \"007\"", cred({ ...app, appId: "007" })),
  E("cred: app privateKeyPath missing", cred({ ...app, privateKeyPath: undefined })), E("cred: app privateKeyPath empty", cred({ ...app, privateKeyPath: "" })),
  E("cred: app installationId missing", cred({ ...app, installationId: undefined })), E("cred: app installationId abc", cred({ ...app, installationId: "abc" })),
  E("ident: null", ident(null)), E("ident: array", ident([])), E("ident: unknown key", ident({ login: "a", footerhost: "x" })),
  E("ident: kind robot", ident({ login: "a", kind: "robot" })), E("ident: kind null", ident({ login: "a", kind: null })), E("ident: kind human", ident({ login: "a", kind: "human" })),
  E("ident: kind absent defaults", ident({ login: "a" })), E("ident: login missing", ident({})), E("ident: login empty", ident({ login: "" })), E("ident: login 5", ident({ login: 5 })),
  E("ident: displayName 5", ident({ login: "a", displayName: 5 })), E("ident: displayName null", ident({ login: "a", displayName: null })),
  E("ident: footerHost empty kept", ident({ login: "a", footerHost: "" })), E("ident: footerHost 5", ident({ login: "a", footerHost: 5 })), E("ident: commitName 5", ident({ login: "a", commitName: 5 })), E("ident: commitEmail 5", ident({ login: "a", commitEmail: 5 })),
  E("ident: all fields", ident({ login: "a", displayName: "A", footerHost: "h", kind: "human", commitName: "n", commitEmail: "e" })),
  E("policy: Machine (case)", { accountId: 1, targetType: "user", onMissingCredential: "Machine" }),
  E("policy: allow", { accountId: 1, targetType: "user", identity: { login: "a" }, onMissingCredential: "allow" }),
  E("policy: null", { accountId: 1, targetType: "user", identity: { login: "a" }, onMissingCredential: null }),
  E("policy: machine", { accountId: 1, targetType: "user", identity: { login: "a" }, onMissingCredential: "machine" })
];

const patAcct = (extra) => ({ accountId: 1, targetType: "user", credential: clone(pat), ...extra });
const appAcct = (id, keyPath) => ({ accountId: id, targetType: "organization", credential: { type: "app", appId: 100, privateKeyPath: keyPath, installationId: id } });
const baseConfig = () => ({ defaultAccount: "alice", accounts: { alice: appAcct(1, "/k"), "acme-org": appAcct(2, "/k"), bob: patAcct({ accountId: 3 }) } });
const withConfig = (patch) => ({ ...baseConfig(), ...patch });
const withAccounts = (accounts) => withConfig({ accounts });
const C = (site, input) => ({ kind: "config", site, input });
const configs = [
  C("config: valid", baseConfig()),
  C("config: valid + every top-level key", withConfig({ onMissingCredential: "machine", exitCodes: "gh", secretRedaction: "detected" })),
  C("config: unknown top-level key (v0.1 accepts)", withConfig({ bogus: 1 })),
  C("config: null", null), C("config: array", []), C("config: string", "x"),
  C("config: top-level appId", withConfig({ appId: 1 })), C("config: top-level privateKeyPath", withConfig({ privateKeyPath: "/k" })),
  C("config: accounts missing", { defaultAccount: "alice" }), C("config: accounts null", withConfig({ accounts: null })), C("config: accounts array", withConfig({ accounts: [] })), C("config: accounts string", withConfig({ accounts: "x" })),
  C("config: account key uppercase", withAccounts({ Alice: appAcct(1, "/k") })), C("config: account key padded", withAccounts({ " alice": appAcct(1, "/k") })), C("config: account key empty", withAccounts({ "": appAcct(1, "/k") })),
  C("config: entry fault surfaces", withAccounts({ alice: { ...appAcct(1, "/k"), bogus: 1 } })),
  C("config: defaultAccount missing", { accounts: baseConfig().accounts }), C("config: defaultAccount number", withConfig({ defaultAccount: 5 })), C("config: defaultAccount blank", withConfig({ defaultAccount: "  " })),
  C("config: defaultAccount uppercase (accepted)", withConfig({ defaultAccount: " ALICE " })), C("config: defaultAccount not listed", withConfig({ defaultAccount: "missing" })),
  C("config: defaultAccount \"constructor\" (v0.1 accepts)", withConfig({ defaultAccount: "constructor" })), C("config: defaultAccount \"__proto__\" (v0.1 accepts)", withConfig({ defaultAccount: "__proto__" })),
  C("config: account key __proto__", JSON.parse('{"defaultAccount":"a","accounts":{"a":{"accountId":1,"targetType":"user","credential":{"type":"pat","tokenPath":"/t"}},"__proto__":{"accountId":2,"targetType":"user","credential":{"type":"pat","tokenPath":"/u"}}}}')),
  C("config: one App, two key paths", withAccounts({ alice: appAcct(1, "/k"), "acme-org": appAcct(2, "/other") })),
  C("config: pat default + app account", withConfig({ defaultAccount: "bob" })),
  C("config: pat default, no app account", { defaultAccount: "bob", accounts: { bob: patAcct({ accountId: 3 }) } }),
  C("config: onMissingCredential bad", withConfig({ onMissingCredential: "allow" })), C("config: onMissingCredential null", withConfig({ onMissingCredential: null })),
  C("config: exitCodes bad", withConfig({ exitCodes: "Gh" })), C("config: secretRedaction bad", withConfig({ secretRedaction: "all" }))
];

// ---- first-error order: every pair of faults applied to a valid entry / config ------------
const entryFaults = {
  flatType: (e) => { e.type = "pat"; }, flatToken: (e) => { e.tokenPath = "/x"; }, unknownKey: (e) => { e.bogus = 1; }, twoUnknown: (e) => { e.b = 1; e.a = 2; },
  noBlocks: (e) => { delete e.credential; delete e.identity; }, policyNextToCred: (e) => { e.onMissingCredential = "machine"; },
  badPolicyNoCred: (e) => { delete e.credential; e.onMissingCredential = "allow"; },
  targetBad: (e) => { e.targetType = "Enterprise"; }, targetMissing: (e) => { delete e.targetType; }, hostBad: (e) => { e.host = "ghe.example.test"; },
  idBad: (e) => { e.accountId = "x"; }, idMissing: (e) => { delete e.accountId; },
  credNotObject: (e) => { e.credential = 5; }, credTypeBad: (e) => { e.credential.type = "ssh"; }, credUnknown: (e) => { e.credential.tokenPath = "/x"; },
  credAppIdBad: (e) => { e.credential.appId = "x"; }, credKeyEmpty: (e) => { e.credential.privateKeyPath = ""; }, credInstBad: (e) => { e.credential.installationId = "x"; },
  identNotObject: (e) => { e.identity = []; }, identUnknown: (e) => { e.identity.footerhost = "x"; }, identKindBad: (e) => { e.identity.kind = "robot"; },
  identLoginEmpty: (e) => { e.identity.login = ""; }, identEmail5: (e) => { e.identity.commitEmail = 5; }
};
const configFaults = {
  topAppId: (c) => { c.appId = 1; }, accountsBad: (c) => { c.accounts = []; }, keyUpper: (c) => { c.accounts.Zed = appAcct(9, "/k"); },
  entryFault: (c) => { c.accounts.alice.bogus = 1; }, defaultMissing: (c) => { delete c.defaultAccount; }, defaultUnlisted: (c) => { c.defaultAccount = "missing"; },
  twoKeyPaths: (c) => { c.accounts["acme-org"].credential.privateKeyPath = "/other"; }, patDefault: (c) => { c.defaultAccount = "bob"; },
  topPolicyBad: (c) => { c.onMissingCredential = "allow"; }, exitBad: (c) => { c.exitCodes = "x"; }, redactBad: (c) => { c.secretRedaction = "x"; }
};
const pairs = (faults, make, kind) => {
  const names = Object.keys(faults), items = [];
  for (let i = 0; i < names.length; i += 1) for (let j = i + 1; j < names.length; j += 1) {
    const input = make();
    try { faults[names[i]](input); faults[names[j]](input); } catch { continue; } // a fault that removed what the other edits
    items.push({ kind, site: `${names[i]} + ${names[j]}`, input });
  }
  return items;
};
const entryPairs = pairs(entryFaults, baseEntry, "entry");
const configPairs = pairs(configFaults, baseConfig, "config");

// ---- report ---------------------------------------------------------------------------
const verbose = process.argv.includes("--all");
const compare = (title, items) => {
  const diffs = items.filter((item) => !same(run(v01, item), run(proto, item)));
  console.log(`\n${title}: ${items.length - diffs.length}/${items.length} identical`);
  if (diffs.length && (verbose || items.length < 120)) {
    for (const item of diffs) console.log(`  DIFF ${item.site}\n    v0.1     ${show(run(v01, item))}\n    zod      ${show(run(proto, item))}`);
  }
  return diffs;
};
// Lines of validators only (for the code-size comparison), counted from each file's own markers.
compare("single faults, entry level", entries);
compare("single faults, config level", configs);
const dEntry = compare("first-error order, entry-level pairs", entryPairs);
const dConfig = compare("first-error order, config-level pairs", configPairs);
if (!verbose && (dEntry.length || dConfig.length)) {
  console.log("\n(pairs: first 6 differences each; rerun with --all for every one)");
  for (const [label, list] of [["entry", dEntry], ["config", dConfig]]) {
    for (const item of list.slice(0, 6)) console.log(`  DIFF ${label} pair ${item.site}\n    v0.1     ${show(run(v01, item))}\n    zod      ${show(run(proto, item))}`);
  }
}

// ---- coverage: which distinct v0.1 messages did the corpus exercise? ------------------
if (process.argv.includes("--messages")) {
  const messages = new Set();
  for (const item of [...entries, ...configs, ...entryPairs, ...configPairs]) {
    const r = run(v01, item);
    if (!r.ok) messages.add(r.message.replace(/Account (acct|alice|acme-org|bob|a)\b/g, "Account <name>").replace(/got:? .*$/, "got ..."));
  }
  console.log(`\n${messages.size} distinct v0.1 message shapes exercised:`);
  for (const m of [...messages].sort()) console.log("  " + m);
}
