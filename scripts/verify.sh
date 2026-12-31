#!/usr/bin/env bash
# Runs every check for the RealmPanel project from source:
#   typecheck + lint + tests + production build for the backend, the web panel and the Android app.
#
# Usage (from anywhere, on Linux/macOS/Git Bash):
#   bash scripts/verify.sh
#
# It needs the dependencies to be installed first:
#   (cd backend && npm ci) && (cd web && npm ci) && (cd android && npm install)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

if command -v bash >/dev/null 2>&1; then
  step "Shell scripts: syntax check"
  for f in install.sh update.sh uninstall.sh scripts/realmpanel-net.sh scripts/verify.sh; do
    bash -n "$f"
  done
  printf '    Shell scripts are syntactically valid\n'
fi

step "Backend: typecheck"
npm --prefix backend run typecheck

step "Backend: lint"
npm --prefix backend run lint

step "Backend: tests"
npm --prefix backend test

step "Backend: build"
npm --prefix backend run build

step "Web panel: typecheck"
npm --prefix web run typecheck

step "Web panel: lint"
npm --prefix web run lint

step "Web panel: tests"
npm --prefix web test

step "Web panel: build"
npm --prefix web run build

if [ -d "$ROOT/android/node_modules" ]; then
  step "Android app: typecheck"
  npm --prefix android run typecheck
else
  step "Android app: skipped typecheck (run 'npm install' in android/ first)"
fi

if [ -d "$ROOT/android/node_modules" ]; then
  step "Android app: bundle check (expo export)"
  (cd android && CI=1 npx expo export --platform android --output-dir dist-export >/dev/null && rm -rf dist-export)
  printf '    Android JS bundle exported successfully\n'
fi

printf '\n\033[1;32mAll checks passed.\033[0m\n'
