<div align="center">

<img src="docs/marketing/assets/logo/logo-mark.svg" width="72" alt="LexNav logo">

# LexNav

**A keyboard-first desktop reader for Austrian and European law**

[![CI](https://github.com/blueqwertz/lexnav/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/blueqwertz/lexnav/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

Type a citation like `879 abgb` or `4 Ob 8/25t` to open a statute or court decision. Browse
an entire law, compare versions side by side, or keep related provisions and decisions open
together. Highlights, projects and watchlists are stored locally.

![LexNav on macOS reading § 879 ABGB with the table of contents](docs/screenshots/reader.webp)

## Run the desktop app

Download the DMG or ZIP for an Apple silicon Mac from [GitHub Releases](https://github.com/blueqwertz/lexnav/releases/latest).
Open the DMG or extract the ZIP, then move `LexNav.app` to Applications.
The build is ad-hoc signed. If Gatekeeper blocks the first launch, follow the steps under
Privacy & Security in [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445).

For Windows x64, choose the setup EXE to install LexNav or the portable EXE to run it directly.
Keep the portable EXE and its `LexNav-data` folder together to move your data with the app.

For desktop development, install Node 24 and pnpm 11.25.0, then run:

```bash
git clone https://github.com/blueqwertz/lexnav.git
cd lexnav
pnpm install --frozen-lockfile --ignore-scripts
cd apps/desktop
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm package` from `apps/desktop` for the application bundle or `pnpm dist` for an
installer. The bundle includes the TypeScript core and runs independently of Python, uv and
the checkout. LexNav opens the existing database at `~/.local/share/ris-navigator/ris.db`
by default. You can override the path with `RIS_NAVIGATOR_DB`.

## Features

- **Quick Search** (`/` or `⌘K`) that understands legal citations: `533 abgb`, `art 7 b-vg`,
  `4 Ob 8/25t`, `RS0014510`, `bgbl i 87/2015`, `estr rz 102`, `art 6 dsgvo`, `C-311/18`, CELEX
  numbers and more. LexNav classifies the input as you type. The citation rules also work offline.
- **Whole-law reader**: a statute reads as one continuous text, provisions load lazily as you
  scroll, and the table of contents follows your cursor.
- **Version history and comparison**: every provision knows which gazette changed it. Compare
  any historical version with the current one side by side or as markup, or open a whole law as
  of a given date.
- **Case law for a provision** (OGH, VwGH, VfGH, BVwG), newest first, plus legal headnotes.
- **Highlights, projects and a watchlist** that notifies you when a watched provision changes.
  Highlights are anchored to the text and survive amendments.
- **Split view**, find-in-document across unloaded parts, citation copying
  (`§ 879 ABGB idF BGBl 1992/275`), light and dark themes.
- **Optional AI fallback**: when no rule matches, a classifier model (Jev by TypeSafe) can pick
  the document type, law, section and court from fixed options. Without an API key LexNav falls
  back to full-text search.

<p align="center">
  <img src="docs/screenshots/split-view.webp" width="49%" alt="Split view with § 879 ABGB and Article 6 GDPR">
  <img src="docs/screenshots/version-comparison.webp" width="49%" alt="Side-by-side comparison of two versions of § 1 MRG">
</p>

![LexNav in dark mode reading the Austrian Supreme Court decision 4 Ob 8/25t](docs/screenshots/decision-dark.webp)

## Keyboard shortcuts

`?` lists keyboard shortcuts and `F2` opens the command palette.

| Key | Action |
|---|---|
| `⌘K` / `Ctrl+K` | Quick Search |
| `n` / `p` | Next / previous provision |
| `⌘F` / `Ctrl+F` | Find in the whole document |
| `↓` or `Enter` / `↑` or `Shift+Enter` | Next / previous match in the search bar |
| `r` · `f` · `J` | References and amendments · versions · case law |
| `c` · `s` | Compare with the current version · switch comparison layout |
| `D` | Open the whole law as of a date |
| `v` then `1`–`4` | Highlight |
| `t` | Toggle split view |
| `y` · `o` | Copy citation · open at the source |

## Also available as a web or terminal app

### Web app

From the repository root with the desktop dependencies installed:

```bash
(cd apps/desktop && pnpm build:web)
LEXNAV_DATA_DIR=./.data LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" \
  LEXNAV_HOST=127.0.0.1 LEXNAV_PORT=8080 \
  uv run --locked --extra web python -m ris_core.web
```

Open <http://127.0.0.1:8080>. Guests can search and read. Passkey accounts save highlights and
projects. See the [web documentation](docs/WEBAPP.md) and [container setup](ops) for self-hosting.

### Terminal app

With Go 1.26 and the Python environment set up, run this from the repository root:

```bash
cd apps/tui
go build -o ris ./cmd/ris
./ris
```

### Optional AI fallback

For desktop, enter your TypeSafe API key in Settings or set `TYPESAFE_API_KEY` before launch.
For the Python web or terminal app, install the Jev extra with
`uv sync --locked --extra web --extra jev` and set `TYPESAFE_API_KEY`.
The optional desktop Claude fallback uses `RIS_NAVIGATOR_AI=claude` with
`ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`.

## Sources

| Source | Content | Licence |
|---|---|---|
| [RIS](https://www.ris.bka.gv.at) (OGD API v2.6) | Federal and state law, decisions, gazettes | CC BY 4.0 |
| [Parlament](https://www.parlament.gv.at) | Government bills and explanatory notes | CC BY 4.0 |
| [BMF Findok](https://findok.bmf.gv.at) | Tax guidelines, BFG decisions | Source: BMF Findok |
| [EUR-Lex / Cellar](https://eur-lex.europa.eu) | EU legislation, treaties, CJEU case law | © European Union |

LexNav is an independent reader. For legally binding text, consult the official promulgation.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    D[Desktop app<br/>Electron + React]
    W[Web app<br/>same React renderer]
    T[Terminal app<br/>Go + Bubble Tea]
  end
  D -- IPC --> B
  T -- stdio --> B
  W -- WebSocket /rpc --> S[ris_core.web<br/>Starlette]
  B[ris_core.bridge<br/>line-delimited JSON-RPC] --> C
  S --> C[ris_core<br/>query rules, parsers,<br/>SQLite store]
  C --> R[(RIS, Parlament,<br/>Findok, EUR-Lex)]
```

| Path | What it is |
|---|---|
| `packages/ris_core` | Python core: source clients, Quick Search rules, XML/HTML parsers, SQLite store, JSON-RPC bridge, web server, accounts and passkeys |
| `packages/core` | TypeScript core used by the desktop app ([docs/TS-CORE.md](docs/TS-CORE.md)). Python is the reference implementation |
| `apps/desktop` | Electron app and the shared React renderer (shadcn/ui) that also powers the web build |
| `apps/tui` | Terminal app in Go (Bubble Tea) |
| `tests` | pytest suite and golden protocol fixtures shared by both cores |
| `ops` | Container image, Caddy and compose files for self-hosting the web app |

More in [docs/DESIGN.md](docs/DESIGN.md) and [docs/WEBAPP.md](docs/WEBAPP.md).

## Development

```bash
uv run --locked --extra web pytest -q -m 'not network'      # Python core, bridge and web server
pnpm install --frozen-lockfile && pnpm --filter @lexnav/core test    # TypeScript core
(cd apps/desktop && pnpm typecheck && pnpm test && pnpm test:renderer && pnpm build:web)
(cd apps/tui && go test ./... && go vet ./...)
```

Headless browser checks (Playwright) cover accessibility (axe, WCAG 2.x AA), load time,
source outages, backup and restore, and the account flow. See [CONTRIBUTING.md](CONTRIBUTING.md)
for the full list and the conventions of this repository.

## Contributing

Bug reports, source fixes and new Quick Search patterns are very welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md) first. Security issues go through
the private reporting process in [SECURITY.md](SECURITY.md).

## Acknowledgements

[Claude Code](https://claude.com/claude-code) was used to help build LexNav.

## License

[MIT](LICENSE) © 2026 Tim Limlei. Legal texts retrieved at runtime remain subject to the terms
of their sources listed above.
