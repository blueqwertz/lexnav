#!/usr/bin/env bash
# Headless smoke run of the whole app (vps, no display): Electron offscreen + software
# rendering, real bridge, a few scripted steps, a screenshot after each step.
#   test/smoke-electron.sh <outdir>      (RIS_NAVIGATOR_DB: use a copy of ris.db!)
# Not a GUI test – looks/feel/keys are checked on the Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-/tmp/ris-desktop-smoke}
rm -rf "$out"
STEPS='__ris.acknowledgeNotice(); __ris.key("Escape");;__ris.search("879 abgb");;__ris.run("pageDown"); __ris.run("pageDown");;__ris.find("guten Sitten");;__ris.key("Escape"); __ris.run("splitToggle");;__ris.search("art 6 dsgvo");;__ris.run("splitToggle"); __ris.run("fassungen");;__ris.key("Escape"); __ris.run("themeDark");;__ris.search("4 Ob 8/25t")'
RIS_DESKTOP_SMOKE="$out" RIS_DESKTOP_SMOKE_JS="${RIS_DESKTOP_SMOKE_JS:-$STEPS}" RIS_DESKTOP_SMOKE_WAIT="${RIS_DESKTOP_SMOKE_WAIT:-5000}" \
  ./node_modules/.bin/electron . --ozone-platform=headless --no-sandbox 2>&1 | grep -v 'ERROR:ui/gl\|ERR: Display\|tu_knl\|^\s*$' || true
ls "$out"
