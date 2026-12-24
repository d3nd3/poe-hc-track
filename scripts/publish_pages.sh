#!/usr/bin/env bash
# Mirror only the public static site files from origin/main into the
# gh-pages branch so GitHub Pages can deploy from a branch without Actions.
#
# Published paths: index.html, .nojekyll, assets/, data/
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new}"

# Avoid overlapping manual/cron publishes on the same machine.
exec 8>/tmp/poe-publish-pages.lock
if ! flock -n 8; then
  exit 0
fi

author_name="$(git config user.name || echo 'poe-hc-track')"
author_email="$(git config user.email || echo 'poe-hc-track@users.noreply.github.com')"

for attempt in 1 2 3 4 5; do
  git fetch -q origin refs/heads/main:refs/remotes/origin/main
  git fetch -q origin refs/heads/gh-pages:refs/remotes/origin/gh-pages 2>/dev/null || true

  index="$(mktemp)"
  trap 'rm -f "$index"' EXIT

  GIT_INDEX_FILE="$index" git read-tree --empty
  git ls-tree -r refs/remotes/origin/main -- index.html .nojekyll assets data \
    | GIT_INDEX_FILE="$index" git update-index --index-info
  tree="$(GIT_INDEX_FILE="$index" git write-tree)"
  rm -f "$index"
  trap - EXIT

  parent="$(git rev-parse -q --verify refs/remotes/origin/gh-pages^{commit} || true)"
  if [ -n "$parent" ] && [ "$(git rev-parse "$parent^{tree}")" = "$tree" ]; then
    exit 0
  fi

  if [ -n "$parent" ]; then
    commit="$(
      printf 'Publish static site from main\n' |
        git -c user.name="$author_name" -c user.email="$author_email" \
          commit-tree "$tree" -p "$parent"
    )"
  else
    commit="$(
      printf 'Publish static site from main\n' |
        git -c user.name="$author_name" -c user.email="$author_email" \
          commit-tree "$tree"
    )"
  fi

  if git push -q origin "$commit:refs/heads/gh-pages"; then
    exit 0
  fi

  echo "gh-pages push raced; retrying..." >&2
done

echo "Failed to publish gh-pages after retries" >&2
exit 1
