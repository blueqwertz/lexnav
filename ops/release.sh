#!/usr/bin/env bash
# Deploy or roll back to a locally loaded image by Git SHA or registry digest.
set -euo pipefail
if [[ $# != 3 || ! $3 =~ ^[^[:space:]]+(:[0-9a-f]{40}|@sha256:[0-9a-f]{64})$ ]]; then
  echo 'Usage: release.sh PROJECT ENV_FILE IMAGE_WITH_GIT_SHA_OR_DIGEST' >&2
  exit 2
fi
env_file=$2
image=$3
docker image inspect "$image" >/dev/null
test -f "$env_file"
umask 077
exec 9>"${env_file}.lock"
flock -n 9
tmp=$(mktemp "${env_file}.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
awk '!/^LEXNAV_IMAGE=/' "$env_file" > "$tmp"
printf 'LEXNAV_IMAGE=%s\n' "$image" >> "$tmp"
LEXNAV_IMAGE="$image" docker compose -f "$(dirname "$0")/compose.yml" -p "$1" \
  --env-file "$tmp" up -d --wait --wait-timeout 90
mv -f -- "$tmp" "$env_file"
