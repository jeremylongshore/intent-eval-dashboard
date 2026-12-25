#!/usr/bin/env sh
# Point this clone's git at the tracked hooks in .beads/hooks, so the commit
# gates in .beads/hooks/pre-commit run on every local commit.
#
#   scripts/install-git-hooks.sh
#
# `pnpm install` runs this through the `prepare` script. It does nothing in CI:
# the scheduled regenerate job installs dependencies and then commits generated
# pages, and a local authoring gate must never sit in that publication path.
# It also does nothing outside a git checkout (a packed copy, a container
# build), where there is no clone to configure.
if [ -n "${CI:-}" ]; then
  exit 0
fi
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  exit 0
fi
git config core.hooksPath .beads/hooks
