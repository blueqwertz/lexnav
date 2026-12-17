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
build. `sh scripts/build-vercel.sh` builds the landing page and the web app. The web app is
served under `https://lexnav.limlei.at/app/` and requires a login. `/demo` redirects there.
Unauthenticated visitors of `/app` are sent to `/login`. The login, logout, `/rpc`, `/health`
and `/account` routes are served by the Python function `api/lexnav.py`. The renderer's
WebSocket closes with code 4401 when the session is missing or invalid, and the renderer then
redirects to the login page.

Set these environment variables in the Vercel project (Production and Preview):

- `LEXNAV_APP_USERS`: one or more `name:<hash>` entries, comma-separated. Create a hash with
  `uv run python scripts/hash-password.py`.
- `LEXNAV_SESSION_SECRET`: at least 32 random characters, for example from
  `openssl rand -base64 48`.

Vercel has no persistent storage for this deployment. User data such as projects and
highlights exists only for the duration of a connection and is not kept between visits. The
legal sources are fetched live. Fluid Compute closes WebSockets after at most 300 seconds, and
the renderer reconnects automatically.

Use a staged production deployment (`vercel deploy --prod --skip-domain`) to verify live
search and the login flow before promoting it.

The hero, mockup frame and glow adapt the free
[Launch UI components](https://www.launchuicomponents.com/docs/sections/hero).
Their MIT license and both font licenses are in `public/`.
