#!/usr/bin/env bash
set -euo pipefail

if [[ -f package-lock.json ]]; then
  npm ci
elif [[ "${GITHUB_EVENT_NAME:-}" == "push" && "${GITHUB_REF:-}" == "refs/heads/app-foundation" ]]; then
  echo "Legacy app-foundation commit has no lockfile; using its isolated compatibility install."
  npm install
else
  echo "ERROR: package-lock.json is required outside legacy app-foundation pushes." >&2
  exit 1
fi
