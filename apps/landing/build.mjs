import { copyFile, cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const site = new URL("./", import.meta.url);
const dist = new URL("./dist/", site);
const marketing = new URL("../../docs/marketing/assets/", site);
const assets = new URL("./assets/", dist);

const files = {
  "logo/logo-mark-black.svg": "logo-mark-black.svg",
  "web/favicon.svg": "favicon.svg",
  "web/og-image.png": "og-image.png",
};

const screenshots = new URL("../../docs/screenshots/", site);
const views = ["reader", "split-view", "version-comparison", "decision-dark"];

await rm(dist, { recursive: true, force: true });
await cp(new URL("./public/", site), dist, { recursive: true });
await mkdir(assets, { recursive: true });
await Promise.all([
  ...Object.entries(files).map(([source, destination]) =>
    copyFile(new URL(source, marketing), new URL(destination, assets)),
  ),
  ...views.map((view) => copyFile(new URL(`${view}.webp`, screenshots), new URL(`${view}.webp`, assets))),
]);

console.log(`Built LexNav landing page in ${fileURLToPath(dist)}`);
