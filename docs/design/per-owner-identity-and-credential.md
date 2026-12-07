# Design: an account entry holds an identity block and a credential block, each optional

**Status: implemented for v0.1 in `src/multi-account-token.mjs` (validation, per-entry
minting and verification) and `src/identity.mjs` (identity and footer from the same
config). `gh-identity-router setup` (`src/setup.mjs`) generates the per-owner
commit-author routing from `identity.commitName`/`commitEmail`.**

## Motivation

Today, identity resolution (comparing a declared identity against the derived
credential) and credential routing (selecting a token per target repository owner) are
two separate mechanisms: identity lives in one per-`$HOME` file
(`~/.agent-identity`), credential routing lives in the owner-keyed `accounts` map.

The motivating case for merging them: an external organization served by its own bot
identity, which must never emit the home identity's signatures in that org's commits,
PRs, or footers. Once identity has to vary *per target owner* rather than per `$HOME`,
both mechanisms need to route on the same key — the target repository owner — so they
belong in the same config, not two separate ones.

## The shape

`accounts.<owner>` gains `accountId`, `targetType`, and `host` (default `github.com`,
for future GitHub Enterprise Server support — not built yet, but the field exists so
adding it later isn't a breaking schema change), plus two independent, optional
blocks:

- `credential` — `type: app` (`appId`, `privateKeyPath`, `installationId`) or
  `type: pat` (`tokenPath`). Self-contained per entry; no top-level App pair to fall
  back to.
- `identity` — `login`, `displayName`, `footerHost` (empty omits the host from the PR
  footer), `kind: agent|human`, `commitName`, `commitEmail`.

At least one block must be present, unless the entry sets `onMissingCredential`
(see [ADR 0001](../adr/0001-policy-when-no-credential-applies.md)). Behavior by which
blocks exist:

| `credential` | `identity` | Token minted? | Footer printed? |
|---|---|---|---|
| yes | yes | yes | yes |
| yes | no | yes | no (exit ≠ 0) |
| no | yes | no: the machine's own credential applies under `onMissingCredential: machine`; blocked otherwise | under `machine`, yes if `gh auth status` matches `identity.login`; blocked, no |
| no | no | — | — (entry invalid unless it sets `onMissingCredential`) |

`defaultAccount` is retained for token routing only, when no owner can be resolved for
a `gh` call; it never supplies a fallback identity. An owner absent from `accounts`,
or with neither block, gets no footer and no token — never a fallback to
`defaultAccount`'s identity or any other entry's.

## Why two independent blocks, not one combined structure

A combined per-owner object (`type`, `appId`, `login`, `displayName` all flat) would
force every account entry to declare an identity to get a credential, or vice versa.
Two optional blocks let an owner opt into routing, identity, or both independently: an
org whose commits and footer should stay silent about the local machine can hold a
`credential` block with no `identity`, and get a working token with nothing written
about who obtained it.

## Why `identity.login` on a PAT entry matters

A fine-grained PAT's acting login is the account that owns the token — independent of
the entry's `accountId` (the resource owner the token is scoped to). `identity.login`
declares which login a PAT entry is expected to act as: a purpose-made machine user,
not the human owner and not a third party's account. The declared-vs-derived identity
check validates the derived `gh auth status` login against this field exactly as it
does today for an App-typed entry's bot login — no second declaration mechanism.

A third party's PAT is refused outright, never accepted under any declaration: using
someone else's credential attributes commits, PRs, and comments to a real person who
did not author them, and shifts accountability onto them with no consent. The intended
answer for a read-write identity that isn't a GitHub App is a **machine user** — a
purpose-made account holding a PAT scoped to the target owner, declared via
`identity.login` as above. The machine's own owner may also act directly, but that
case is explicitly a human-authored action (see `kind: human` below), not an agent
identity, and never gets an agent footer attached to it.

## Why the per-`$HOME` identity file is retired, with no legacy reader

Keeping a per-`$HOME` identity file as a fallback when an entry has no `identity`
block would mean any allow-listed owner with only a `credential` block silently
inherits the home's identity — precisely the leak this design exists to close, and
the opposite of the explicit opt-in intended here. So the retirement is a clean
break, not a migration path: once this ships, there is no code path that reads a
per-`$HOME` identity file. An existing host migrates its declared identity into its
account entries' `identity` blocks once, at cutover.

The identity comparison and footer-rendering logic lives in `src/identity.mjs` (a
sibling of `src/multi-account-token.mjs`, not a merge into it), with `bin/identity.sh` a
thin POSIX-sh shim that keeps its own flags (`--footer`, `--check`, `--self-check`)
working for existing callers. `src/identity.mjs` reads `identity` blocks from the same
per-owner config `src/multi-account-token.mjs` resolves accounts from, through that
module's own config loader and `resolveAccount`, instead of the retired per-`$HOME` file.
It resolves the owner like a token does but with the `defaultAccount` fallback disabled.

## How the implementation reads the matrix

- An entry with no credential under `onMissingCredential: machine` makes the token
  command exit 3 with nothing on stdout. The `gh` wrapper treats exactly that code as
  "run the real `gh` unchanged" and the Git credential helper as "answer nothing". Every
  other non-zero code still fails closed: a blocked owner exits 5 (4 under
  `exitCodes: gh`), and the Git helper answers `quit=1` for it and for any failed mint.
- Identity commands exit 0 (holds), 1 (declared login differs from the derived one) or 2
  (refused). Credential-only, blocked, absent, unresolvable, and invalid-config owners are all 2
  with nothing on stdout, for `--check` as well as `--footer`: an owner with no `identity`
  block has no declared signer to verify, so a pre-push gate refuses it too.
- A derived login that is not a GitHub App is accepted only when `identity.login` names
  exactly that login and the entry vouches for it — `kind: human`, or a PAT credential for
  a machine user. No declaration can bless a login it does not name. The tool cannot tell
  a machine user from a third party's account by login alone, so "a third party's PAT is
  refused" is enforced as far as login equality goes (and, for a PAT entry that declares
  `identity.login`, by `--verify` checking `GET /user` against it); beyond that the
  declaration is an attestation.

## What this deliberately does not do

It does not decide *where* an identity that must not share the home identity's agent
memory, global instructions, or prompt history runs — that's a machine-level choice (a
separate OS user), documented as a recommendation in the README's "Identity isolation"
section, not encoded in this schema. Config routing alone cannot close that leak path.

Verifying the commit-author routing is split across two commands. `setup` *generates* the
`includeIf` fragment from `identity.commitName`/`commitEmail`, and `setup --verify` checks the
fragment it wrote is still in place. `doctor` checks the rest: that each owner's token
identity, commit author and footer agree with its declared identity, and, for directories
passed with `--scan`, that each clone's `origin` matches the `includeIf` patterns. It is
report-only and does not fix anything. A clean `doctor` run does not cover clones outside the
scanned directories (a bare run scans none), remotes other than `origin`, a repo's own
`user.*` overrides, or `insteadOf` rewrites; the README's "Doctor" section lists these.
