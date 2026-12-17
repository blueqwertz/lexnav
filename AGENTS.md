# LexNav agent guide

Briefing for coding agents (Claude Code reads it as `CLAUDE.md`) and for human contributors who
want the short version. User-facing text in the app is German; code, comments, commit messages
and this guide are English.

## Architecture

- The Python core lives in `packages/ris_core/src/ris_core`.
  - `service.py` combines the queries to RIS, Findok, EUR-Lex and the Parliament.
  - `query.py` holds the deterministic Quick Search rules; `jev.py` the optional AI fallback.
  - `store.py` keeps legal data and user data in SQLite.
  - `bridge.py` exposes the core as line-delimited JSON-RPC (`python -m ris_core.bridge`).
  - `web.py` serves the web build and WebSocket RPC under `/rpc`; `WEB_OPS` is the allow-list
    of operations a browser may call.
  - `accounts.py` and `passkeys.py` manage accounts, sessions and passkeys.
- `apps/desktop` contains Electron and the React renderer shared by desktop and web.
  Electron routes IPC to the bundled TypeScript core in a worker thread. The browser talks to
  the Python web server over WebSocket.
  The web build ends up in `apps/desktop/dist/web`.
- `apps/tui` is the Go/Bubble Tea app; it starts the same bridge.
- `packages/core` is the TypeScript port of the core (`docs/TS-CORE.md`). Until step K.8 the
  Python core stays the reference.
- `packages/server` is the web server on the TypeScript core (K.6): WebSocket and HTTP-stream
  `/rpc` with `WEB_OPS`, open registration with passkeys (capped by `LEXNAV_MAX_USERS`), user data in Postgres or
  SQLite. Vercel runs it as `api/lexnav.ts`; `web.py` remains for the self-hosted preview.
- `tests/fixtures/golden` holds the golden protocol cases (`scripts/golden.py` records them).
- `docs/DESIGN.md` and `docs/WEBAPP.md` describe architecture and flows;
  `docs/DESKTOP-PARITY.md` and `docs/TUI-PARITY.md` track feature parity between the apps.

## Setup and checks

Run from the repository root with Python 3.12, uv 0.13.8 and Node 24.

```bash
export CI=true ELECTRON_SKIP_BINARY_DOWNLOAD=1
uv sync --locked --extra web
npm install --global pnpm@11.25.0
pnpm install --frozen-lockfile --ignore-scripts          # root workspace: packages/core
(cd apps/desktop && pnpm install --frozen-lockfile --ignore-scripts)

uv run --locked --extra web pytest -q -m 'not network'
pnpm --filter @lexnav/core typecheck && pnpm --filter @lexnav/core test
pnpm --filter @lexnav/server typecheck && pnpm --filter @lexnav/server test
pnpm golden                # golden protocol cases against the TypeScript core
(cd apps/desktop && pnpm typecheck && pnpm test && pnpm test:renderer && pnpm build:web)
(cd apps/tui && go test ./... && go vet ./...)           # when the TUI changes
```

Tests never hit the network unless marked `network` (`uv run pytest -m network`).
`tests/test_preview_*.py` exercise Linux deployment scripts and need `flock`.

## Running the web app locally

```bash
local_data=$(mktemp -d)
trap 'rm -rf -- "$local_data"' EXIT
LEXNAV_DATA_DIR="$local_data" LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" \
  LEXNAV_HOST=127.0.0.1 LEXNAV_PORT=8080 \
  uv run --locked --extra web python -m ris_core.web
```

The TypeScript web server (as deployed on Vercel) runs locally with a SQLite login store; passkeys
work on `http://localhost:<port>`:

```bash
local_data=$(mktemp -d)
trap 'rm -rf -- "$local_data"' EXIT
LEXNAV_DATA_DIR="$local_data" LEXNAV_SESSION_SECRET="$(openssl rand -base64 48)" \
  LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" LEXNAV_LANDING_DIR="$PWD/apps/landing/dist" \
  LEXNAV_PORT=8080 node packages/server/src/main.ts
```

The web build must have been built with `--base /app/` for this layout (`scripts/build-vercel.sh`).

## Browser acceptance runs

Run in `apps/desktop` after `pnpm build:web` and `pnpm exec playwright install chromium`. Each
run starts an isolated server with canned answers and throwaway accounts and cleans up after
itself. `LEXNAV_TEST_SCREENSHOTS=<dir>` stores screenshots, `LEXNAV_TEST_URL=<url>` points a run
at a running instance instead.

| Script | Checks |
|---|---|
| `pnpm test:outage` | Findok returns HTTP 502 and recovers; EUR-Lex keeps working; WebSocket reconnects |
| `pnpm test:error-reports` | Opt-in error reports: consent, revocation, browser and HTTP errors, operator view |
| `pnpm test:logs` | No search terms, error texts or credentials end up in the INFO log |
| `pnpm test:help` | FAQ, keyboard use and search examples on phone and desktop sizes |
| `pnpm test:a11y` | axe-core (WCAG 2.x A/AA) on every main view, light and dark; throttled load time, LCP, CLS |
| `pnpm test:restore` | Backup with `scripts/preview-backup.py`, restore, each account sees only its projects |
| `pnpm test:account` | Passkey login/logout, highlights across two browser contexts, export, account deletion |
| `pnpm test:mobile` | The Quick Search examples on iPhone, Android and iPad sizes |
| `pnpm screens` | Regenerates the demo screenshots in `docs/marketing/assets/screens/` |

Report only checks that actually ran, and label headless browser and renderer tests as such.
UI changes need screenshots at 390 × 844 and 1440 × 900.

## Conventions

- Commit messages: English, imperative, at most 72 characters in the subject, optionally with a
  scope such as `core:`, `desktop:`, `web:`, `tui:`, `ts-core:`, `ops:`, `ci:`, `docs:`, `test:`.
- Configuration goes through `LEXNAV_*` / `RIS_NAVIGATOR_*` environment variables, never through
  files in the repository. Never commit `ops/*.env`.
- New core operations are not reachable from the browser until they are added to `WEB_OPS`
  after a review.
- Temporary files go into a `mktemp -d` directory guarded by `trap 'rm -rf -- "$dir"' EXIT`.
- After a push to `main`, check the CI run of that commit; a red run takes priority over new work.

## Version and release

The version lives only in `packages/ris_core/src/ris_core/_version.py`. Change it with
`python scripts/set-version.py X.Y.Z`, then update `CHANGELOG.md` ([docs/RELEASE.md](docs/RELEASE.md)).
After a version change pnpm needs `pnpm install --frozen-lockfile --ignore-scripts` once.

## Self-hosting

`ops/` contains the container setup (Caddy, compose, release script).
[docs/WEB-OPERATIONS.md](docs/WEB-OPERATIONS.md) and [docs/passkeys-tailnet.md](docs/passkeys-tailnet.md)
document how the maintainer runs a private preview on a tailnet, including backups, alerts and
content-free logs.
