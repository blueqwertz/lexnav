# Security Policy

## Supported versions

Only the latest release and the `main` branch receive security fixes.

## Reporting a vulnerability

Please do **not** open a public issue. Report vulnerabilities privately through
[GitHub security advisories](https://github.com/blueqwertz/ris-navigator/security/advisories/new).
Include the affected component (core, web server, desktop app, TUI), steps to reproduce and the
impact you expect. You will get an answer within a week.

Areas that matter most:

- the web server (`ris_core/web.py`): the `WEB_OPS` allow-list, origin checks, rate limits;
- accounts, sessions and passkeys (`ris_core/accounts.py`, `ris_core/passkeys.py`);
- the Electron shell: context isolation, IPC surface, external links;
- outgoing requests: LexNav must only contact the configured legal sources.
