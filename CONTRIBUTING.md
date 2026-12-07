# Contributing to LexNav

Thanks for helping make Austrian law easier to read. Bug reports, fixes for source quirks and
new Quick Search patterns are especially welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Search inputs are the heart of LexNav. If a citation does not open what you expect, a bug
  report with the exact input and the expected document is already a valuable contribution.
- The app's user interface is German. Code, comments, commit messages and documentation for
  developers are English.

## Development setup

You need Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 24 with pnpm 11 and, for the
terminal app, Go 1.26. [AGENTS.md](AGENTS.md) lists the exact commands; in short:

```bash
uv sync --locked --extra web
pnpm install --frozen-lockfile
(cd apps/desktop && pnpm install --frozen-lockfile)
```

## Checks

Every pull request runs the same checks as CI. Please run the ones that apply locally:

```bash
uv run --locked --extra web pytest -q -m 'not network'
pnpm --filter @lexnav/core typecheck && pnpm --filter @lexnav/core test
(cd apps/desktop && pnpm typecheck && pnpm test && pnpm test:renderer && pnpm build:web)
(cd apps/tui && go test ./... && go vet ./...)
```

Tests must not use the network. Record a fixture under `tests/fixtures` instead
(`scripts/dump_doc_fixtures.py` helps), and mark the rare live test with `@pytest.mark.network`.
UI changes should come with screenshots at 390 × 844 and 1440 × 900, light and dark.

## Pull requests

- Keep each pull request focused on one change.
- Write commit messages in English, imperative mood, subject at most 72 characters, with an
  optional scope such as `core:`, `desktop:`, `web:`, `tui:` or `docs:`.
- Changes to the bridge protocol need updated golden cases (`python scripts/golden.py`) and must
  keep the Python and TypeScript cores in step.
- New operations stay unreachable from the browser until they are added to `WEB_OPS` in
  `ris_core/web.py`; explain in the pull request why the operation is safe to expose.
- Be gentle with the public sources: respect the per-host limits in `ris_core/net.py` and never
  add scraping that bypasses them.

## Using coding agents

Agent-assisted contributions are welcome. Agents should read [AGENTS.md](AGENTS.md) first, and
you remain responsible for reviewing and testing what you submit.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By participating you agree to
uphold it.
