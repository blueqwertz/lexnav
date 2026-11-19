#!/usr/bin/env bash
set -Eeuo pipefail

if (( $# > 1 )); then
    echo "Usage: $0 [commit]" >&2
    exit 2
fi

repo=$(git -C "$(dirname -- "$0")" rev-parse --show-toplevel)
service=lexnav-preview.service
dropins="/etc/systemd/system/$service.d"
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

if (( $# == 0 )); then
    git -C "$repo" fetch origin main
fi
sha=$(git -C "$repo" rev-parse --verify --end-of-options "${1:-origin/main}^{commit}")
release="$releases/$sha"
previous=$(systemctl show "$service" -p WorkingDirectory --value)
managed=(release.conf preview.conf logging.conf release-lex15.conf zz-lex17-search-read.conf)
scratch=$(mktemp -d "$preview/.deploy.XXXXXXXX")
changing_unit=0
created_release=0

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

write_dropin() {
    local source=$1 name=$2
    sudo -n install -m 0644 -- "$source" "$dropins/.$name.next" &&
        sudo -n mv -fT -- "$dropins/.$name.next" "$dropins/$name"
}

restore_unit() {
    local name
    for name in "${managed[@]}"; do
        if [[ -f "$scratch/previous/$name" ]]; then
            write_dropin "$scratch/previous/$name" "$name" || return 1
        else
            sudo -n rm -f -- "$dropins/$name" "$dropins/.$name.next" || return 1
        fi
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
        else
            echo "Rollback failed. Drop-in backups are in $scratch/previous." >&2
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

cat > "$scratch/release.conf" <<CONFIG
[Service]
WorkingDirectory=$release
ExecStart=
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
Environment=LEXNAV_LIMIT_ANON_DAY=200
Environment=LEXNAV_LIMIT_ACCOUNT_DAY=2000
Environment=LEXNAV_LIMIT_EXEMPT_READ_OPS=1
CONFIG

if [[ $release != "$previous" || -e "$dropins/logging.conf" ||
      -e "$dropins/release-lex15.conf" || -e "$dropins/zz-lex17-search-read.conf" ]] ||
    ! cmp -s "$scratch/release.conf" "$dropins/release.conf" ||
    ! cmp -s "$scratch/preview.conf" "$dropins/preview.conf" ||
    ! wait_for_health; then
    mkdir -- "$scratch/previous"
    for name in "${managed[@]}"; do
        if [[ -f "$dropins/$name" ]]; then
            cp -p -- "$dropins/$name" "$scratch/previous/$name"
        fi
    done
    sudo -n install -d -m 0755 -- "$dropins"
    changing_unit=1
    write_dropin "$scratch/release.conf" release.conf
    write_dropin "$scratch/preview.conf" preview.conf
    sudo -n rm -f -- "$dropins/logging.conf" "$dropins/release-lex15.conf" "$dropins/zz-lex17-search-read.conf"
    sudo -n systemctl daemon-reload
    if [[ $(systemctl show "$service" -p WorkingDirectory --value) != "$release" ]]; then
        echo "The effective WorkingDirectory does not point to $release." >&2
        exit 1
    fi
    sudo -n systemctl restart "$service"
    wait_for_health
    changing_unit=0
fi
created_release=0

# The legacy rollback still needs this package until the first healthy cutover.
if [[ -e "$legacy_patch" ]]; then
    sudo -n rm -rf -- "$legacy_patch"
fi

# Retain the live release, the one we replaced, and one more by recency.
touch -- "$release"
kept=1
if [[ $previous != "$release" && $previous == "$releases/"* && -d "$previous" ]]; then
    kept=2
fi
while IFS=' ' read -r _ name; do
    [[ $name =~ ^[0-9a-f]{40}$ ]] || continue
    candidate="$releases/$name"
    if [[ $candidate == "$release" || $candidate == "$previous" ]]; then
        continue
    fi
    if (( kept < 3 )); then
        (( kept += 1 ))
    else
        rm -rf -- "$candidate"
    fi
done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -nr)

printf 'Preview: %s\nHealth OK: %s/health\n' "$sha" "$origin"
