# Spike: schema library for config validation (throwaway)

**Not to be merged, and safe to delete once the decision on the tracking issue is made.**
This branch exists only to back a written comparison with a working prototype. It adds a
runtime dependency on purpose, which `main` must not get without a separate decision.

What is on the branch:

- `src/multi-account-token.mjs`: `validateAccountEntry` and `validateConfig` (with the
  credential and identity validators they call) re-implemented with zod. Exports are
  unchanged, so the existing tests import it as before.
- `spike-32/baseline.mjs`: a verbatim copy of `main`'s `src/multi-account-token.mjs`, the
  hand-written v0.1 validators the prototype is compared against.
- `spike-32/diff.mjs`: runs one corpus through both and compares the full error string, or
  the accepted output with `isDeepStrictEqual`. The corpus is one fault per message site,
  plus every pair of faults (to compare which error comes first).
- `spike-32/jitless-check.mjs`: counts Function-constructor calls (zod compiles validators
  at runtime by default) while the same corpus runs, with and without zod's `jitless`
  switch.

```bash
npm ci
node spike-32/diff.mjs                      # summary and any differences
node spike-32/diff.mjs --messages           # also list the distinct v0.1 messages exercised
node spike-32/jitless-check.mjs             # Function-constructor calls with zod's defaults
node spike-32/jitless-check.mjs --jitless   # none, and the same results
npm test                                    # 4 installed-layout tests fail by design, see below
```

`npm test` is expected to report 4 failures here, all in `test/wrappers.test.mjs`: `setup`
copies `src/multi-account-token.mjs` on its own into `~/.local/share/gh-identity-router/`,
where `import "zod"` cannot resolve. That is a finding, not a bug in the prototype.
