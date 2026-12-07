#!/bin/sh
set -eu

node apps/landing/build.mjs
(
    cd apps/desktop
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 npx --yes pnpm@11.25.0 install --frozen-lockfile --ignore-scripts
    npx --yes pnpm@11.25.0 exec vite build --config vite.web.config.ts --base /demo/
)
uv run --python 3.12 --locked --no-dev --extra web python scripts/third_party_notices.py --web
mkdir -p apps/landing/dist/demo
cp -R apps/desktop/dist/web/. apps/landing/dist/demo/
