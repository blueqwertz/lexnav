# LexNav landing page

The public site at `https://lexnav.limlei.at` is a static product introduction. Its interactive
demo switches between screenshots from the actual app. The screenshots and brand assets are
copied from `docs/marketing/assets` on each build.

## Local preview

Run from the repository root:

```sh
node apps/landing/build.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory apps/landing/dist
```

Open <http://127.0.0.1:8080>.

## Vercel

Import the repository, keep its root as the project root, and let `vercel.json` configure the
build. Add `lexnav.limlei.at` in the project's Domains settings and use the exact DNS record
Vercel shows for the domain. The production deployment contains only the static page and its
assets.

The hero, mockup frame and glow adapt the free
[Launch UI components](https://www.launchuicomponents.com/docs/sections/hero).
Their MIT license and both font licenses are in `public/`.
