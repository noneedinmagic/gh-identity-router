# Working on this repo

- **This repository is public, so leave out anything a reader can't look up:** other
  repositories' issues, private tooling, machine or host names, personal names. If a
  decision came from a private source, restate the reasoning here in plain prose.
  `scripts/scrub-check.mjs` (the last step of `npm test`) only catches a fixed list of
  words, so re-read the diff for the rest before each commit.
- The repo owner's GitHub login is fine in any file. The agents' bot logins belong only in
  `.github/ai-policy.yml`; the scrub check fails on them anywhere else.
- Use the terms defined in [CONTEXT.md](CONTEXT.md) in code, docs and error messages. Each
  entry lists the words to avoid because they are ambiguous here.
- While working, run only the test file for what you changed
  (`node --test test/<name>.test.mjs`), then `npm test` once at the end. CI repeats it on
  every supported Node version, so there is no need to re-run a passing suite.
- `main` only takes pull requests. Name branches `feat/`, `fix/`, `docs/` or `chore/`, and
  start commit subjects with a conventional type (`fix: …`, `test: …`).
