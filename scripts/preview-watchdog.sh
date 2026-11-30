#!/usr/bin/env bash
# Local watchdog for the LexNav Tailnet preview.
#   preview-watchdog.sh [check]   check /health, restart the service on failure
#   preview-watchdog.sh report    list outages of the last 24 h from the journal
# Journal lines carry only time, result and attempt counts, never content.
set -uo pipefail

url=${LEXNAV_WATCHDOG_URL:-http://127.0.0.1:18711/health}
service=${LEXNAV_WATCHDOG_SERVICE:-lexnav-preview.service}
unit=${LEXNAV_WATCHDOG_UNIT:-lexnav-preview-watchdog.service}
checks=${LEXNAV_WATCHDOG_CHECKS:-2}
check_delay=${LEXNAV_WATCHDOG_CHECK_DELAY:-5}
restarts=${LEXNAV_WATCHDOG_RESTARTS:-2}
recovery_wait=${LEXNAV_WATCHDOG_RECOVERY_WAIT:-30}
lock=${LEXNAV_WATCHDOG_LOCK:-}
restart_cmd=${LEXNAV_WATCHDOG_RESTART_CMD:-}
since=${LEXNAV_WATCHDOG_SINCE:-24 hours ago}
journalctl_bin=${LEXNAV_WATCHDOG_JOURNALCTL:-journalctl}

healthy() {
    curl -fsS --max-time 5 "$url" 2>/dev/null | jq -e '.ok == true' >/dev/null 2>&1
}

log() {
    printf 'lexnav-watchdog %s\n' "$*"
}

report() {
    local lines
    lines=$("$journalctl_bin" -u "$unit" --since "$since" -o short-iso --no-pager 2>/dev/null |
        grep -F 'lexnav-watchdog event=outage') || true
    if [[ -z $lines ]]; then
        echo "Keine Ausfaelle seit '$since'."
        return 0
    fi
    printf '%s\n' "$lines"
    local total failed
    total=$(printf '%s\n' "$lines" | wc -l)
    failed=$(printf '%s\n' "$lines" | grep -c 'result=failed') || true
    echo "Ausfaelle: $total, davon nicht behoben: $failed"
}

check() {
    local i n
    if [[ -n $lock && -e $lock ]]; then
        exec 9<"$lock"
        if ! flock -n 9; then
            log "event=skipped reason=deploy"
            return 0
        fi
    fi
    for (( i=1; i<=checks; i++ )); do
        if healthy; then
            [[ ${LEXNAV_WATCHDOG_LOG_OK:-0} == 1 ]] && log "event=check result=ok checks=$i"
            if (( i > 1 )); then
                log "event=outage result=recovered attempts=0 note=transient"
            fi
            return 0
        fi
        (( i < checks )) && sleep "$check_delay"
    done
    for (( n=1; n<=restarts; n++ )); do
        if [[ -n $restart_cmd ]]; then
            bash -c "$restart_cmd" >/dev/null 2>&1
        else
            systemctl restart "$service" >/dev/null 2>&1
        fi
        local waited=0
        while (( waited <= recovery_wait )); do
            if healthy; then
                log "event=outage result=recovered attempts=$n"
                return 0
            fi
            sleep 1
            waited=$(( waited + 1 ))
        done
    done
    log "event=outage result=failed attempts=$restarts"
    return 1
}

case ${1:-check} in
    check) check ;;
    report) report ;;
    *) echo "Usage: $0 [check|report]" >&2; exit 2 ;;
esac
