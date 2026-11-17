#!/usr/bin/env bash
# Run periodically from an independent machine. The state file tracks delivered transitions.
set -euo pipefail
: "${LEXNAV_HEALTH_URL:?}" "${LEXNAV_ALERT_URL:?}" "${LEXNAV_ALERT_STATE:?}"
umask 077
exec 9>"${LEXNAV_ALERT_STATE}.lock"
flock -n 9
previous=up
if [[ -f $LEXNAV_ALERT_STATE ]]; then
  read -r previous < "$LEXNAV_ALERT_STATE"
fi
current=down
if curl -fsS --max-time 5 "$LEXNAV_HEALTH_URL" 2>/dev/null | jq -e '.ok == true' >/dev/null 2>&1; then
  current=up
fi
if [[ $current != "$previous" ]]; then
  curl -fsS --max-time 10 -o /dev/null -H 'Content-Type: application/json' \
    --data "{\"status\":\"$current\"}" "$LEXNAV_ALERT_URL"
  tmp=$(mktemp "${LEXNAV_ALERT_STATE}.XXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  printf '%s\n' "$current" > "$tmp"
  mv -f -- "$tmp" "$LEXNAV_ALERT_STATE"
fi
[[ $current == up ]]
