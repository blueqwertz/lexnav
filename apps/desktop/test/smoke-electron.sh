#!/usr/bin/env bash
# Offscreen smoke run with the bundled core and a disposable SQLite database.
# Run after pnpm build. Pass an output directory to keep the screenshots.
set -euo pipefail
out=${1:-}
cd "$(dirname "$0")/.."
mkdir -p .tmp
scratch=$(mktemp -d "$PWD/.tmp/smoke-electron.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
STEPS='__ris.acknowledgeNotice(); __ris.key("Escape");;__ris.search("879 abgb");;__ris.run("pageDown"); __ris.run("pageDown");;__ris.find("guten Sitten");;__ris.key("Escape"); __ris.run("splitToggle");;__ris.search("art 6 dsgvo");;__ris.run("splitToggle"); __ris.run("fassungen");;__ris.key("Escape"); __ris.run("themeDark");;__ris.search("4 Ob 8/25t")'
RIS_NAVIGATOR_DB="$scratch/ris.db" RIS_DESKTOP_SMOKE="$scratch" \
  RIS_DESKTOP_SMOKE_JS="${RIS_DESKTOP_SMOKE_JS:-$STEPS}" RIS_DESKTOP_SMOKE_WAIT="${RIS_DESKTOP_SMOKE_WAIT:-5000}" \
  ./node_modules/.bin/electron . --ozone-platform=headless --no-sandbox
test -s "$scratch/step-0.png"
if [[ -n "$out" ]]; then
  mkdir -p "$out"
  cp "$scratch"/step-*.png "$out/"
fi
