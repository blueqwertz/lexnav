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
served at `/`, the web app under `https://lexnav.limlei.at/app/` behind the login. `/demo`
redirects there, and visitors of `/app` without a session cookie are sent to `/login`.

`/login`, `/logout`, `/account`, `/rpc` (WebSocket and HTTP stream) and `/health` are served by the
Node function `api/lexnav.ts`, which runs the TypeScript web server from `packages/server` on the
TypeScript core (Fluid compute, region `fra1`). The renderer's WebSocket closes with code 4401
when the session is missing or invalid, and the renderer then redirects to the login page.

Login is passkey-only and has exactly one owner: as long as nobody has claimed the installation,
`/login` offers to create a passkey, and the first person who does becomes the owner. After that,
registration is closed for good; only the logged-in owner can add passkeys for further devices
(`/login` → „Weiteres Gerät hinzufügen“). „Auf allen Geräten abmelden“ invalidates every session.
Passkeys are bound to `lexnav.limlei.at`; they do not work on preview URLs.

Environment variables (Production):

- `LEXNAV_SESSION_SECRET`: at least 32 random characters (`openssl rand -base64 48`), signs the
  session cookie.
- `DATABASE_URL`: Postgres for the owner, passkeys, ceremonies and the owner's user data. Set
  by the Neon integration (Vercel Marketplace, free plan, region Frankfurt). Without it the login
  stays closed (`/login` answers 503) – never a throwaway store, since a lost owner record would
  reopen the claim.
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
