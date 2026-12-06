#!/usr/bin/env bash
# Runs first in the publish workflow, before anything is sent to npm. It fails unless the
# pushed `publish/v<version>` tag, the `v<version>` tag, the commit being built and
# package.json's version all agree.
#
# Inputs: GITHUB_REF_NAME (the pushed tag, e.g. publish/v0.1.1), plus the working
# directory's package.json, `origin` remote and checked-out HEAD.
set -euo pipefail

fail() {
  echo "::error::$*" >&2
  exit 1
}

version=$(node --input-type=commonjs -p "require('./package.json').version")

# ponytail: stable MAJOR.MINOR.PATCH only, one anchored regex. npm silently "cleans"
# v0.1.1 and 01.2.3 into a different published version than the tag names, and refuses
# prereleases without --tag. Swap for a semver library when prereleases are wanted (#75).
if ! [[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  fail "package.json version '$version' is not a plain MAJOR.MINOR.PATCH"
fi

publish_tag="${GITHUB_REF_NAME:?GITHUB_REF_NAME is not set}"
[[ "$publish_tag" == "publish/v$version" ]] ||
  fail "pushed tag '$publish_tag' does not match package.json version (expected publish/v$version)"

version_tag="v$version"
# Ask both for the tag and its peeled commit: an annotated tag lists the commit on the
# `^{}` line, a lightweight tag only has the plain line.
refs=$(git ls-remote --tags origin "refs/tags/$version_tag" "refs/tags/$version_tag^{}")
[[ -n "$refs" ]] || fail "tag $version_tag does not exist on origin; push it together with $publish_tag"

tag_commit=$(awk -v ref="refs/tags/$version_tag^{}" '$2 == ref { print $1 }' <<<"$refs")
[[ -n "$tag_commit" ]] || tag_commit=$(awk -v ref="refs/tags/$version_tag" '$2 == ref { print $1 }' <<<"$refs")

# HEAD is the commit the workflow checked out for the pushed tag.
head_commit=$(git rev-parse HEAD)
[[ "$tag_commit" == "$head_commit" ]] ||
  fail "$version_tag points at $tag_commit but this run builds $head_commit; tag the same commit"

echo "ok: $publish_tag and $version_tag both point at $head_commit (version $version)"
