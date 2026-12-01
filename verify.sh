#!/usr/bin/env bash
# Replay a public result using an operator-selected, immutable dashboard revision.
set -euo pipefail
if [[ $# -lt 3 || ! $1 =~ ^[0-9a-f]{40}$ || ! $2 =~ ^[0-9a-f]{40}$ ]]; then
  echo "Usage: ./verify.sh RENDERER_SHA PUBLICATION_SHA /evals/|/results/.../ [--html FILE] [--manifests DIR]" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")" && pwd -P)
renderer=$1
publication=$2
shift 2
if ! git --no-replace-objects -C "$root" merge-base --is-ancestor "$renderer" "$publication"; then
  echo "The renderer must belong to the selected publication history" >&2
  exit 1
fi
umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/dashboard-replay.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
git init --quiet "$scratch/renderer"
git --no-replace-objects -C "$scratch/renderer" fetch --quiet --no-tags --depth=1 "$root" "$renderer"
git -C "$scratch/renderer" -c advice.detachedHead=false checkout --quiet --detach "$renderer"
(
  cd "$scratch/renderer"
  pnpm install --frozen-lockfile --ignore-scripts >&2
  pnpm run build >&2
)
node --experimental-strip-types "$root/scripts/replay-public-results.mjs" "$scratch/renderer" "$scratch" "$publication" "$@"
