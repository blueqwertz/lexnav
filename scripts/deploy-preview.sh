#!/usr/bin/env bash
set -Eeuo pipefail

if (( $# > 2 )) || { (( $# == 2 )) && [[ $1 != --resume-auto ]]; }; then
    echo "Usage: $0 [commit | --auto | --pause-auto | --resume-auto [commit]]" >&2
    exit 2
fi

repo=$(git -C "$(dirname -- "$0")" rev-parse --show-toplevel)
service=lexnav-preview.service
system_units=/etc/systemd/system
unit_path="$system_units/$service"
dropins="$unit_path.d"
legacy_patch=/etc/lexnav-preview/search-read
origin=https://preview.example.ts.net:8443
rp_id=preview.example.ts.net
port=18711
service_user=$(systemctl show "$service" -p User --value)
if [[ $(id -un) != "$service_user" || $service_user == root ]]; then
    echo "Run as the unprivileged service user ($service_user)." >&2
    exit 1
fi
service_home=$(getent passwd "$service_user" | cut -d: -f6)
preview="$service_home/.local/share/lexnav-preview"
releases="$preview/releases"
mkdir -p "$releases"
exec 9>"$preview/deploy.lock"
flock 9

pause_file="$preview/auto-deploy.paused"
blocked_dir="$preview/auto-deploy.blocked"
pause_auto() {
    printf '%s\n' "$1" > "$pause_file"
    printf 'Automatic preview deployment paused: %s\n' "$1"
}

mode=${1:-}
case $mode in
    --pause-auto)
        pause_auto "paused by operator"
        exit 0
        ;;
    --resume-auto)
        if (( $# == 2 )); then
            sha=$(git -C "$repo" rev-parse --verify --end-of-options "$2^{commit}")
            rm -f -- "$blocked_dir/$sha"
            printf 'Automatic preview deployment unblocked for %s.\n' "$sha"
        fi
        rm -f -- "$pause_file"
        echo "Automatic preview deployment resumed."
        exit 0
        ;;
    --auto)
        if [[ -f $pause_file ]]; then
            printf 'Automatic preview deployment paused: %s\n' "$(cat "$pause_file")"
            exit 0
        fi
        ;;
esac

target=${1:-origin/main}
if (( $# == 0 )) || [[ $target == --auto ]]; then
    git -C "$repo" fetch origin main
    target=origin/main
fi
sha=$(git -C "$repo" rev-parse --verify --end-of-options "$target^{commit}")
release="$releases/$sha"
previous=$(systemctl show "$service" -p WorkingDirectory --value)

require_green_main() {
    local runs head
    runs=$(cd "$repo" && gh run list --workflow ci.yml --branch main --event push \
        --commit "$sha" --limit 1 --json headSha,status,conclusion)
    if ! jq -e --arg sha "$sha" '.[0] | .headSha == $sha and
            .status == "completed" and .conclusion == "success"' <<< "$runs" >/dev/null; then
        echo "Waiting for successful main CI for $sha."
        exit 0
    fi
    head=$(git -C "$repo" ls-remote --exit-code origin refs/heads/main)
    if [[ $head != "$sha"$'\t'refs/heads/main ]]; then
        echo "Skipping $sha because main moved."
        exit 0
    fi
}

if [[ $mode == --auto ]]; then
    if [[ $release == "$previous" ]]; then
        echo "Preview already active: $sha"
        exit 0
    fi
    if [[ -f "$blocked_dir/$sha" ]]; then
        printf 'Skipping blocked preview commit %s after automatic rollback.\n' "$sha"
        exit 0
    fi
    require_green_main
elif (( $# )); then
    previous_sha=${previous##*/}
    if [[ $previous == "$releases/$previous_sha" && $previous_sha =~ ^[0-9a-f]{40}$ &&
          $previous_sha != "$sha" ]] &&
        ! git -C "$repo" merge-base --is-ancestor "$previous_sha" "$sha"; then
        pause_auto "manual rollback from $previous_sha to $sha"
    fi
fi

managed=(release.conf preview.conf egress.conf logging.conf release-lex15.conf zz-lex17-search-read.conf)
obsolete=(logging.conf release-lex15.conf zz-lex17-search-read.conf)
egress_tool="$release/scripts/preview-egress.py"
backup_unit=lexnav-preview-backup.service
backup_timer=lexnav-preview-backup.timer
storage_unit=lexnav-preview-storage.service
storage_timer=lexnav-preview-storage.timer
cert_unit=lexnav-preview-cert.service
cert_timer=lexnav-preview-cert.timer
cleanup_unit=lexnav-preview-cleanup.service
cleanup_timer=lexnav-preview-cleanup.timer
scratch=$(mktemp -d "$preview/.deploy.XXXXXXXX")
changing_unit=0
created_release=0

sources_healthy() {
    curl -fsS --max-time 5 "$origin/health" | jq -e '.ok == true and .sources_down == []' >/dev/null
}

wait_for_health() {
    local attempt
    for (( attempt=1; attempt<=20; attempt++ )); do
        if systemctl is-active --quiet "$service" &&
            curl -fs --max-time 2 "http://127.0.0.1:$port/health" | jq -e '.ok == true' >/dev/null &&
            curl -fs --max-time 2 "$origin/health" | jq -e '.ok == true' >/dev/null; then
            return 0
        fi
        sleep 1
    done
    return 1
}

write_config() {
    local source=$1 target=$2
    sudo -n install -m 0644 -- "$source" "$target.next" &&
        sudo -n mv -fT -- "$target.next" "$target"
}

configure_backup() {
    local template="$release/ops/preview/$backup_unit.in"
    local link="$preview/backup-release"
    [[ -f $template ]] || return 0
    sed "s|@SCRIPT@|$link/scripts/preview-backup.py|g" "$template" > "$scratch/$backup_unit"
    cp -- "$release/ops/preview/$backup_timer" "$scratch/$backup_timer"
    sudo -n install -d -o root -g root -m 0700 /var/backups/lexnav-preview
    ln -s -- "$release" "$scratch/backup-release"
    mv -fT -- "$scratch/backup-release" "$link"
    if ! cmp -s "$scratch/$backup_unit" "$system_units/$backup_unit" ||
        ! cmp -s "$scratch/$backup_timer" "$system_units/$backup_timer"; then
        systemd-analyze verify "$scratch/$backup_unit" "$scratch/$backup_timer"
        write_config "$scratch/$backup_unit" "$system_units/$backup_unit"
        write_config "$scratch/$backup_timer" "$system_units/$backup_timer"
        sudo -n systemctl daemon-reload
    fi
    sudo -n systemctl enable --now "$backup_timer"
    configure_storage_check
}

configure_storage_check() {
    local template="$release/ops/preview/$storage_unit.in"
    local link="$preview/backup-release"
    [[ -f $template ]] || return 0
    sed "s|@SCRIPT@|$link/scripts/preview-storage.py|g" "$template" > "$scratch/$storage_unit"
    cp -- "$release/ops/preview/$storage_timer" "$scratch/$storage_timer"
    if ! cmp -s "$scratch/$storage_unit" "$system_units/$storage_unit" ||
        ! cmp -s "$scratch/$storage_timer" "$system_units/$storage_timer"; then
        systemd-analyze verify "$scratch/$storage_unit" "$scratch/$storage_timer"
        write_config "$scratch/$storage_unit" "$system_units/$storage_unit"
        write_config "$scratch/$storage_timer" "$system_units/$storage_timer"
        sudo -n systemctl daemon-reload
    fi
    sudo -n systemctl enable --now "$storage_timer"
    configure_cert_check
}

configure_cert_check() {
    local template="$release/ops/preview/$cert_unit.in"
    local link="$preview/backup-release"
    [[ -f $template ]] || return 0
    sed "s|@SCRIPT@|$link/scripts/preview-cert.py|g" "$template" > "$scratch/$cert_unit"
    cp -- "$release/ops/preview/$cert_timer" "$scratch/$cert_timer"
    if ! cmp -s "$scratch/$cert_unit" "$system_units/$cert_unit" ||
        ! cmp -s "$scratch/$cert_timer" "$system_units/$cert_timer"; then
        systemd-analyze verify "$scratch/$cert_unit" "$scratch/$cert_timer"
        write_config "$scratch/$cert_unit" "$system_units/$cert_unit"
        write_config "$scratch/$cert_timer" "$system_units/$cert_timer"
        sudo -n systemctl daemon-reload
    fi
    sudo -n systemctl enable --now "$cert_timer"
    configure_cleanup
}

configure_cleanup() {
    local template="$release/ops/preview/$cleanup_unit.in"
    local link="$preview/backup-release"
    [[ -f $template ]] || return 0
    sed "s|@SCRIPT@|$link/scripts/preview-cleanup.py|g" "$template" > "$scratch/$cleanup_unit"
    cp -- "$release/ops/preview/$cleanup_timer" "$scratch/$cleanup_timer"
    if ! cmp -s "$scratch/$cleanup_unit" "$system_units/$cleanup_unit" ||
        ! cmp -s "$scratch/$cleanup_timer" "$system_units/$cleanup_timer"; then
        systemd-analyze verify "$scratch/$cleanup_unit" "$scratch/$cleanup_timer"
        write_config "$scratch/$cleanup_unit" "$system_units/$cleanup_unit"
        write_config "$scratch/$cleanup_timer" "$system_units/$cleanup_timer"
        sudo -n systemctl daemon-reload
    fi
    sudo -n systemctl enable --now "$cleanup_timer"
}

configure_watchdog() {
    local template="$release/ops/preview/lexnav-preview-watchdog.service.in"
    local wd_unit=lexnav-preview-watchdog.service wd_timer=lexnav-preview-watchdog.timer
    [[ -f $template ]] || return 0
    sed "s|@SCRIPT@|$preview/backup-release/scripts/preview-watchdog.sh|g" "$template" > "$scratch/$wd_unit"
    cp -- "$release/ops/preview/$wd_timer" "$scratch/$wd_timer"
    if ! cmp -s "$scratch/$wd_unit" "$system_units/$wd_unit" ||
        ! cmp -s "$scratch/$wd_timer" "$system_units/$wd_timer"; then
        systemd-analyze verify "$scratch/$wd_unit" "$scratch/$wd_timer"
        write_config "$scratch/$wd_unit" "$system_units/$wd_unit"
        write_config "$scratch/$wd_timer" "$system_units/$wd_timer"
        sudo -n systemctl daemon-reload
    fi
    sudo -n systemctl enable --now "$wd_timer"
}

configure_journal_retention() {
    local source="$release/ops/preview/journald-lexnav.conf"
    local dir=/etc/systemd/journald.conf.d target=/etc/systemd/journald.conf.d/zz-lexnav-retention.conf
    [[ -f $source ]] || return 0
    if ! cmp -s "$source" "$target"; then
        sudo -n install -d -o root -g root -m 0755 "$dir"
        write_config "$source" "$target"
        sudo -n systemctl restart systemd-journald
    fi
    # Fail loudly if the effective journald configuration lacks the limit.
    local cfg
    cfg=$(systemd-analyze cat-config systemd/journald.conf 2>/dev/null) &&
        grep -Eq '^MaxRetentionSec=30day$' <<<"$cfg" &&
        grep -Eq '^MaxFileSec=1week$' <<<"$cfg"
}

restore_config() {
    local target=$1 snapshot="$scratch/previous/${1##*/}"
    if [[ -f $snapshot ]]; then
        write_config "$snapshot" "$target"
    else
        sudo -n rm -f -- "$target" "$target.next"
    fi
}

restore_unit() {
    local name
    restore_config "$unit_path" || return 1
    for name in "${managed[@]}"; do
        restore_config "$dropins/$name" || return 1
    done
    sudo -n systemctl daemon-reload &&
        sudo -n systemctl restart "$service" &&
        wait_for_health
}

cleanup() {
    local status=$?
    if (( changing_unit )); then
        echo "Deployment failed. Restoring $previous." >&2
        if restore_unit; then
            echo "Previous preview passed both health checks." >&2
            if [[ $mode == --auto ]]; then
                if mkdir -p -- "$blocked_dir" && touch -- "$blocked_dir/$sha"; then
                    printf 'Automatic preview deployment blocked for %s after rollback.\n' "$sha" >&2
                else
                    pause_auto "could not block preview commit $sha after rollback"
                fi
            fi
        else
            echo "Rollback failed. Systemd configuration backups are in $scratch/previous." >&2
            pause_auto "rollback health check failed"
            return "$status"
        fi
    fi
    if (( created_release )); then
        rm -rf -- "$release"
    fi
    rm -rf -- "$scratch"
    return "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ! -f "$release/.build-complete" || ! -x "$release/.venv/bin/python" ||
      ! -s "$release/apps/desktop/dist/web/index.html" ]]; then
    if [[ $release == "$previous" ]]; then
        echo "Cannot rebuild the active release in place: $release" >&2
        exit 1
    fi
    created_release=1
    rm -rf -- "$release"
    mkdir -- "$release"
    git -C "$repo" archive "$sha" | tar -x -C "$release"
    (
        cd "$release"
        export UV_PROJECT_ENVIRONMENT="$release/.venv" UV_NO_DEV=1
        uv sync --locked --extra web
        cd apps/desktop
        ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile --ignore-scripts
        pnpm build:web
    )
    test -x "$release/.venv/bin/python"
    test -s "$release/apps/desktop/dist/web/index.html"
    touch "$release/.build-complete"
fi

unit_template="$release/ops/preview/$service"
if [[ ! -f $unit_template ]]; then
    # Commits before the unit was versioned can use the deploy checkout's unit.
    unit_template="$repo/ops/preview/$service"
fi
cp -- "$unit_template" "$scratch/$service"

cat > "$scratch/release.conf" <<CONFIG
[Service]
WorkingDirectory=$release
ExecStart="$release/.venv/bin/python" -m ris_core.web
Environment="LEXNAV_WEB_DIR=$release/apps/desktop/dist/web"
CONFIG

cat > "$scratch/preview.conf" <<CONFIG
[Service]
Environment=LEXNAV_HOST=127.0.0.1
Environment=LEXNAV_PORT=$port
Environment=LEXNAV_ALLOWED_ORIGINS=$origin
Environment=LEXNAV_ACCOUNT_ORIGIN=$origin
Environment=LEXNAV_PASSKEY_RP_ID=$rp_id
Environment=LEXNAV_SMTP_HOST=
Environment=LEXNAV_LOG=WARNING
Environment=LEXNAV_CACHE_LOG_INTERVAL=60
Environment=LEXNAV_ERROR_REPORTS=1
Environment=LEXNAV_LIMIT_ANON_DAY=200
Environment=LEXNAV_LIMIT_ACCOUNT_DAY=2000
Environment=LEXNAV_LIMIT_EXEMPT_READ_OPS=1
Environment=PYTHONDONTWRITEBYTECODE=1
Environment=PYTHONUNBUFFERED=1
CONFIG

if [[ -f $egress_tool ]]; then
    addresses=$("$release/.venv/bin/python" "$egress_tool" addresses)
    # Tailscale Serve reaches the backend via loopback. The host uses resolved's DNS stub.
    allowed="127.0.0.1 127.0.0.53 $addresses"
    cat > "$scratch/egress.conf" <<CONFIG
[Service]
IPAddressAllow=
IPAddressAllow=$allowed
IPAddressDeny=any
CONFIG
fi

egress_changed=0
if [[ -f $scratch/egress.conf ]]; then
    cmp -s "$scratch/egress.conf" "$dropins/egress.conf" || egress_changed=1
elif [[ -e $dropins/egress.conf ]]; then
    egress_changed=1
fi

if [[ $release != "$previous" || -e "$dropins/logging.conf" ||
      -e "$dropins/release-lex15.conf" || -e "$dropins/zz-lex17-search-read.conf" ]] ||
    (( egress_changed )) ||
    ! cmp -s "$scratch/$service" "$unit_path" ||
    ! cmp -s "$scratch/release.conf" "$dropins/release.conf" ||
    ! cmp -s "$scratch/preview.conf" "$dropins/preview.conf" ||
    ! wait_for_health; then
    if [[ -f $egress_tool ]]; then
        # Exercise the candidate policy in its own cgroup before touching the running unit.
        if [[ ! -e $dropins/egress.conf ]]; then
            sources_healthy
        fi
        sudo -n systemd-run --quiet --wait --pipe --collect -p "User=$service_user" \
            -p "IPAddressAllow=$allowed" -p IPAddressDeny=any \
            "$release/.venv/bin/python" "$egress_tool" tls
    fi
    if [[ $mode == --auto ]]; then
        # Building and checking source connectivity can take longer than a CI push.
        require_green_main
        echo "Deploying green main commit $sha."
    fi
    mkdir -- "$scratch/previous"
    if [[ -f $unit_path ]]; then
        cp -p -- "$unit_path" "$scratch/previous/$service"
    fi
    for name in "${managed[@]}"; do
        if [[ -f "$dropins/$name" ]]; then
            cp -p -- "$dropins/$name" "$scratch/previous/$name"
        fi
    done
    sudo -n install -d -m 0755 -- "$dropins"
    changing_unit=1
    write_config "$scratch/$service" "$unit_path"
    for name in release.conf preview.conf egress.conf; do
        if [[ -f "$scratch/$name" ]]; then
            write_config "$scratch/$name" "$dropins/$name"
        else
            sudo -n rm -f -- "$dropins/$name"
        fi
    done
    for name in "${obsolete[@]}"; do
        sudo -n rm -f -- "$dropins/$name"
    done
    sudo -n systemctl daemon-reload
    if [[ $(systemctl show "$service" -p WorkingDirectory --value) != "$release" ]]; then
        echo "The effective WorkingDirectory does not point to $release." >&2
        exit 1
    fi
    sudo -n systemctl restart "$service"
    wait_for_health
    if [[ -f $egress_tool ]]; then
        "$release/.venv/bin/python" "$egress_tool" rpc "$origin"
        sources_healthy
    fi
    changing_unit=0
fi
created_release=0
configure_backup
configure_watchdog
configure_journal_retention

# The legacy rollback still needs this package until the first healthy cutover.
if [[ -e "$legacy_patch" ]]; then
    sudo -n rm -rf -- "$legacy_patch"
fi

# Retain the live release, the one we replaced, and one more by recency.
touch -- "$release"
backup_release=$(readlink "$preview/backup-release" || true)
kept=1
if [[ $previous != "$release" && $previous == "$releases/"* && -d "$previous" ]]; then
    kept=2
fi
while IFS=' ' read -r _ name; do
    [[ $name =~ ^[0-9a-f]{40}$ ]] || continue
    candidate="$releases/$name"
    if [[ $candidate == "$release" || $candidate == "$previous" || $candidate == "$backup_release" ]]; then
        continue
    fi
    if (( kept < 3 )); then
        (( kept += 1 ))
    else
        rm -rf -- "$candidate"
    fi
done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -nr)

printf 'Preview: %s\nHealth OK: %s/health\n' "$sha" "$origin"
