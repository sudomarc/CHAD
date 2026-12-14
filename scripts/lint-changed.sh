#!/usr/bin/env bash
set -euo pipefail

# Lint only TypeScript/JavaScript files changed relative to the target branch.
# On main after a merge, there may be no changed files; that is a successful no-op.
mapfile -t files < <(
  git diff --name-only --diff-filter=ACMRT origin/main...HEAD -- src tests |
    grep -E '\.(ts|tsx|js|jsx)$' || true
)

if (("${#files[@]}" == 0)); then
  echo "No changed TypeScript/JavaScript files to lint."
  exit 0
fi

npx biome lint --max-diagnostics=none "${files[@]}"
