import { copyFile, cp, mkdir } from "node:fs/promises";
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

const views = {
  reader: "reader",
  search: "suche",
  compare: "fassungsvergleich",
};

for (const [view, name] of Object.entries(views)) {
  files[`screens/lexnav-${name}-desktop-dark-1440x900.webp`] = `${view}-desktop.webp`;
  files[`screens/lexnav-${name}-mobil-dark-390x844.webp`] = `${view}-mobile.webp`;
}

await cp(new URL("./public/", site), dist, { recursive: true });
await mkdir(assets, { recursive: true });
await Promise.all(
  Object.entries(files).map(([source, destination]) =>
    copyFile(new URL(source, marketing), new URL(destination, assets)),
  ),
);

console.log(`Built LexNav landing page in ${fileURLToPath(dist)}`);
