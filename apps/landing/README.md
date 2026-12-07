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
build. The public demo at `https://lexnav.limlei.at/demo/` serves the shared web renderer
and talks to the Python core over the same-origin `/rpc` WebSocket. The demo uses live
legal sources in guest mode. Its source cache is temporary and instance-local. Fluid
Compute closes WebSockets after at most 300 seconds, and the renderer reconnects automatically.

Run `sh scripts/build-vercel.sh` from the repository root to build both the landing page
and the demo. This requires Node, npm and uv. Use a staged production deployment
(`vercel deploy --prod --skip-domain`) to verify live search before promoting it.

The hero, mockup frame and glow adapt the free
[Launch UI components](https://www.launchuicomponents.com/docs/sections/hero).
Their MIT license and both font licenses are in `public/`.
