#!/usr/bin/env bash
# Usage: data.sh {backup|restore} PROJECT ENV_FILE ARCHIVE
set -euo pipefail
if [[ $# != 4 || ( $1 != backup && $1 != restore ) ]]; then
  echo 'Usage: data.sh {backup|restore} PROJECT ENV_FILE ARCHIVE' >&2
  exit 2
fi
compose=(docker compose -f "$(dirname "$0")/compose.yml" -p "$2" --env-file "$3")
archive=$4
umask 077
exec 9>"$3.lock"
flock -n 9

running=$("${compose[@]}" ps --status running -q web)
if [[ $1 == backup ]]; then
  test ! -e "$archive"
  tmp=$(mktemp "${archive}.XXXXXX")
  cleanup() {
    rm -f -- "$tmp"
    if [[ -n $running ]]; then
      "${compose[@]}" start web >&2
    fi
  }
  trap cleanup EXIT
  if [[ -n $running ]]; then
    "${compose[@]}" stop web >&2
  fi
  # Preserve SQLite journals as well. The shared legal-document cache can be rebuilt.
  "${compose[@]}" run --no-deps --rm -T --entrypoint sh web -ec     'cd /data; test -s accounts.db; tar -czf - --exclude=./cache.db --exclude="./cache.db-*" .' > "$tmp"
  tar -tzf "$tmp" >/dev/null
  ln -- "$tmp" "$archive"
else
  if [[ -n $running ]]; then
    echo 'Restore requires a stopped project with an empty volume.' >&2
    exit 1
  fi
  # Only restore archives created by this script, into a separate project with an empty volume.
  "${compose[@]}" run --no-deps --rm -T --entrypoint sh web -ec     'cd /data; test -z "$(ls -A)"; tar -xzf -; test -s accounts.db' < "$archive"
fi
