#!/bin/bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cd "$root"
mkdir -p .tmp "$here/.build"
stage="$(mktemp -d -p "$root/.tmp")"
trap 'rm -rf "$stage"' EXIT

export TMPDIR="$stage"
export UV_CACHE_DIR="$here/.build/uv-cache"
export UV_TOOL_DIR="$stage/tools"
export CLANG_MODULE_CACHE_PATH="$here/.build/clang-cache"

core="$root/packages/ris_core"
case "${1:-}" in
    "") ;;
    --ai) core="$core[ai]" ;;
    *) echo "Aufruf: $0 [--ai]" >&2; exit 2 ;;
esac

uv tool run --python 3.13 --with "$core" pyinstaller@6.22.3 \
    --noconfirm --onedir --name ris-backend \
    --distpath "$stage/dist" --workpath "$stage/work" --specpath "$stage" \
    "$here/Backend/bridge.py"

bundle="$stage/Quick RIS.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
cp "$here/Info.plist" "$bundle/Contents/Info.plist"
swiftc -O -parse-as-library -module-name QuickRIS -target "$(uname -m)-apple-macosx14.0" \
    -Xfrontend -disable-sandbox -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
    -o "$bundle/Contents/MacOS/QuickRIS" \
    "$here"/Sources/QuickRIS/*.swift
mv "$stage/dist/ris-backend" "$bundle/Contents/Resources/ris-backend"
codesign --verify --strict "$bundle/Contents/Resources/ris-backend/ris-backend"
codesign --force --sign - "$bundle"
codesign --verify --deep --strict "$bundle"

destination="$here/.build/Quick RIS.app"
rm -rf "$destination"
mv "$bundle" "$destination"
printf '%s\n' "$destination"
