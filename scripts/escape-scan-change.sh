#!/usr/bin/env bash
# Scan the change between two commits for test-weakening edits: an added skip
# marker, a deleted assertion, a lowered threshold, an edit to a pinned file.
#
#   scripts/escape-scan-change.sh BASE HEAD
#
# CI runs this on every pull request with BASE and HEAD set to the first parent
# of GitHub's merge commit and the merge commit itself, so the scanned diff is
# exactly what the pull request would add to the base branch.
#
# Exit codes: 0 clean; 1 a finding that needs an engineer's decision; 2 a
# refused change, or nothing could be scanned. A scan of nothing is never a
# pass: an unknown commit, an empty diff and a missing scanner all exit 2.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 BASE HEAD" >&2
  exit 2
fi
base=$1
head=$2
harness="$(cd "$(dirname "$0")/.." && pwd -P)/node_modules/.bin/audit-harness"

if [[ ! -x "$harness" ]]; then
  echo "::error::escape-scan: the audit-harness binary is not installed, so nothing was scanned" >&2
  exit 2
fi
for commit in "$base" "$head"; do
  if ! git rev-parse --verify --quiet "${commit}^{commit}" >/dev/null; then
    echo "::error::escape-scan: ${commit} is not a commit in this checkout, so nothing was scanned" >&2
    exit 2
  fi
done
if git diff --quiet "$base" "$head"; then
  echo "::error::escape-scan: no difference between ${base} and ${head}, so nothing was scanned" >&2
  exit 2
fi

echo "escape-scan: $(git diff --numstat "$base" "$head" | wc -l) changed file(s) between $(git rev-parse --short "$base") and $(git rev-parse --short "$head")"
exec "$harness" escape-scan --range "${base}..${head}"
