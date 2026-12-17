# LexNav landing page

The public site at `https://lexnav.limlei.at` is a static product introduction. Its
showcase switches between the desktop app screenshots from the main README
(`docs/screenshots`). Brand assets come from `docs/marketing/assets`. Both are copied on each build.

## Local preview

Run from the repository root:

```sh
node apps/landing/build.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory apps/landing/dist
```

Open <http://127.0.0.1:8080>.

## Vercel

Import the repository, keep its root as the project root, and let `vercel.json` configure the
build. `sh scripts/build-vercel.sh` builds the landing page and the web app; the landing page is
served at `/`, the web app under `https://lexnav.limlei.at/app/`, usable with or without login.
`/demo` redirects there.

`/login`, `/logout`, `/account`, `/rpc` (WebSocket and HTTP stream) and `/health` are served by the
Node function `api/lexnav.ts`, which runs the TypeScript web server from `packages/server` on the
TypeScript core (Fluid compute, region `fra1`). Without a valid session the connection is
anonymous: search and reading work, saving user data answers „Anmelden zum Speichern“, and search
requests are rate-limited per IP. The WebSocket closes with code 4401 only when a session is
revoked while it is open; the renderer then redirects to the login page.

Login is passkey-only. Up to `LEXNAV_MAX_USERS` (default 100) people can register at `/login`
with a unique user name and a passkey; the cap is enforced atomically in Postgres. The first
account (or the owner from the single-owner era) is the admin. Logged-in users can add passkeys
for further devices of their own account (`/login` → „Weiteres Gerät hinzufügen“), log out on all
devices, and delete their account with all their data.
Passkeys are bound to `lexnav.limlei.at`; they do not work on preview URLs.

Environment variables (Production):

- `LEXNAV_SESSION_SECRET`: at least 32 random characters (`openssl rand -base64 48`), signs the
  session cookie.
- `DATABASE_URL`: Postgres for accounts, passkeys, ceremonies, user data and the shared
  rate-limit counters. Set by the Neon integration (Vercel Marketplace, free plan, region
  Frankfurt). Without it the login stays closed (`/login` answers 503) and limits are counted
  per instance only.
- optional limits: `LEXNAV_MAX_USERS` (100), searches without login per IP
  `LEXNAV_LIMIT_ANON_MINUTE` (20) / `LEXNAV_LIMIT_ANON_DAY` (200), with login per account
  `LEXNAV_LIMIT_USER_MINUTE` (60) / `LEXNAV_LIMIT_USER_DAY` (2000), registrations per IP
  `LEXNAV_LIMIT_SIGNUP_HOUR` (5) / `LEXNAV_LIMIT_SIGNUP_DAY` (20).
- optional `LEXNAV_ORIGIN` (default `https://lexnav.limlei.at`) and `LEXNAV_PASSKEY_RP_ID`
  (default: host of the origin).

User data (highlights, projects, watchlist, settings) is the same SQLite file as on the desktop;
each function instance works on a copy and writes it back to Postgres after every change. Legal
sources are fetched live; responses are cached per instance in memory and in a SQLite cache in
`/tmp`. Fluid compute closes WebSockets after at most 300 seconds, and the renderer reconnects
automatically.

Use a staged production deployment (`vercel deploy --prod --skip-domain`) to verify live
search and the login flow before promoting it.

The hero, mockup frame and glow adapt the free
[Launch UI components](https://www.launchuicomponents.com/docs/sections/hero).
Their MIT license and both font licenses are in `public/`.
