<div align="center">

<img src="docs/marketing/assets/logo/logo-mark.svg" width="72" alt="LexNav logo">

# LexNav

**Austrian law at your fingertips. Type it, read it.**

[![CI](https://github.com/blueqwertz/ris-navigator/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/blueqwertz/ris-navigator/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.12](https://img.shields.io/badge/python-3.12-3776ab.svg)
![Node 24](https://img.shields.io/badge/node-24-5fa04e.svg)
![Go 1.26](https://img.shields.io/badge/go-1.26-00add8.svg)

</div>

LexNav is a fast, keyboard-first reader for Austrian and European law. One search box opens
statutes, court decisions, Federal Law Gazettes, government bills, tax guidelines and EU law
from the official open-data sources, and a reader built for long legal texts lets you jump,
compare versions, highlight and collect what you need.

It runs as a **desktop app** (Electron), a **web app** (any browser, phone included) and a
**terminal app** (Go + Bubble Tea), all on the same core.

> The user interface is in German, as is the law it serves. This README and the code are in English.

<p align="center">
  <img src="docs/marketing/assets/screens/lexnav-reader-desktop-light-1440x900.webp" width="49%" alt="Reader with table of contents">
  <img src="docs/marketing/assets/screens/lexnav-fassungsvergleich-desktop-dark-1440x900.webp" width="49%" alt="Side-by-side version comparison">
</p>

## Features

- **Quick Search** (`/` or `⌘K`) that understands legal citations: `533 abgb`, `art 7 b-vg`,
  `4 Ob 8/25t`, `RS0014510`, `bgbl i 87/2015`, `estr rz 102`, `art 6 dsgvo`, `C-311/18`, CELEX
  numbers and more. The rules are deterministic and work offline; the input is classified while
  you type.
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

### Sources

| Source | Content | Licence |
|---|---|---|
| [RIS](https://www.ris.bka.gv.at) (OGD API v2.6) | Federal and state law, decisions, gazettes | CC BY 4.0 |
| [Parlament](https://www.parlament.gv.at) | Government bills and explanatory notes | CC BY 4.0 |
| [BMF Findok](https://findok.bmf.gv.at) | Tax guidelines, BFG decisions | Source: BMF Findok |
| [EUR-Lex / Cellar](https://eur-lex.europa.eu) | EU legislation, treaties, CJEU case law | © European Union |

LexNav is an unofficial tool and not affiliated with any of these institutions. It is not legal
advice; only the official promulgations are legally binding.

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
| `packages/core` | TypeScript port of the core, in progress ([docs/TS-CORE.md](docs/TS-CORE.md)); the Python core stays the reference |
| `apps/desktop` | Electron app and the shared React renderer (shadcn/ui) that also powers the web build |
| `apps/tui` | Terminal app in Go (Bubble Tea) |
| `tests` | pytest suite and golden protocol fixtures shared by both cores |
| `ops` | Container image, Caddy and compose files for self-hosting the web app |

More in [docs/DESIGN.md](docs/DESIGN.md) and [docs/WEBAPP.md](docs/WEBAPP.md).

## Getting started

You need [uv](https://docs.astral.sh/uv/) and Python 3.12, plus Node 24 with pnpm for the
desktop and web apps, or Go 1.26 for the terminal app.

```bash
git clone https://github.com/blueqwertz/ris-navigator.git lexnav
cd lexnav
uv sync --extra web
```

### Desktop app

```bash
cd apps/desktop
pnpm install
pnpm dev          # development with hot reload
pnpm dist         # installers: dmg/zip (macOS), AppImage (Linux), NSIS (Windows), unsigned
```

The main process starts the Python bridge as a child process and forwards requests, streaming
events and cancellations over IPC (context isolation, sandbox, no `nodeIntegration`).

### Web app

```bash
(cd apps/desktop && pnpm install && pnpm build:web)
LEXNAV_DATA_DIR=./.data LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" \
  LEXNAV_HOST=127.0.0.1 LEXNAV_PORT=8080 \
  uv run --extra web python -m ris_core.web
```

Then open <http://127.0.0.1:8080>. Guests can search and read; accounts with passkeys keep
highlights and projects. Configuration is done entirely with `LEXNAV_*` environment variables,
see [docs/WEBAPP.md](docs/WEBAPP.md) and the container setup in [`ops/`](ops).

### Terminal app

```bash
cd apps/tui && go build -o ris ./cmd/ris && ./ris
```

Your data (cache, highlights, projects, watchlist) lives in
`~/.local/share/ris-navigator/ris.db`; override it with `RIS_NAVIGATOR_DB`.

### AI fallback (optional)

```bash
uv sync --extra jev
export TYPESAFE_API_KEY=...       # https://console.typesafe.ai
```

## Keyboard

`?` lists every key and `F2` every command. The essentials:

| Key | Action |
|---|---|
| `/` `⌘K` | Quick Search |
| `n` / `p` | Next / previous provision |
| `⌘F` · `⌘G` | Find in the whole document · jump to a provision |
| `r` · `f` · `J` | References and amendments · versions · case law |
| `c` · `s` | Compare with the current version · side by side ↔ markup |
| `D` | Whole law as of a date |
| `v` then `1`–`4` | Highlight |
| `t` | Split view |
| `y` · `o` | Copy citation · open at the source |

## Development

```bash
uv run --extra web pytest -q -m 'not network'      # Python core, bridge and web server
pnpm install && pnpm --filter @lexnav/core test    # TypeScript core
cd apps/desktop && pnpm typecheck && pnpm test && pnpm test:renderer && pnpm build:web
cd apps/tui && go test ./... && go vet ./...
```

Headless browser checks (Playwright) cover accessibility (axe, WCAG 2.x AA), load time,
source outages, backup and restore, and the account flow. See [CONTRIBUTING.md](CONTRIBUTING.md)
for the full list and the conventions of this repository.

LexNav is developed with [Claude Code](https://claude.com/claude-code). [AGENTS.md](AGENTS.md)
(also linked as `CLAUDE.md`) is the briefing every coding agent reads before it works on the
repository.

## Contributing

Bug reports, source fixes and new Quick Search patterns are very welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md) first. Security issues go through
[SECURITY.md](SECURITY.md), not public issues.

## License

[MIT](LICENSE) © 2026 Tim Limlei. Legal texts retrieved at runtime remain subject to the terms
of their sources listed above.
