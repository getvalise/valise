#!/usr/bin/env node
/**
 * Render public/favicon.svg to the raster icons browsers and the iPhone ask
 * for by name: /favicon.ico, the apple-touch-icon and the manifest sizes,
 * and the Mac app's AppIcon.icns. The outputs are committed; run this only
 * when the mark changes.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const svg = readFileSync("public/favicon.svg", "utf8");
const browser = await chromium.launch();

async function png(size, square = false, mark = svg) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  await page.setContent(
    `<style>html,body{margin:0}body>svg{display:block;width:${size}px;height:${size}px}</style>${square ? mark.replace('rx="5"', 'rx="0"') : mark}`,
  );
  const buffer = await page.screenshot({ omitBackground: true });
  await page.close();
  return buffer;
}

// iOS rounds the corners itself and paints transparency black, so its icon
// is a full square.
writeFileSync("public/apple-touch-icon.png", await png(180, true));
writeFileSync("public/icon-192.png", await png(192));
writeFileSync("public/icon-512.png", await png(512));

// An ICO is a directory of images, and PNG payloads are valid in one.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map((size) => png(size)));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((size, i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(size, at);
  header.writeUInt8(size, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(images[i].length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += images[i].length;
});
writeFileSync("public/favicon.ico", Buffer.concat([header, ...images]));

// macOS draws no mask: the icon carries its own shape on Apple's grid, an
// 824 px rounded square with a 100 px margin on a 1024 canvas.
const mac = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-opacity="0.3"/></filter></defs><g filter="url(#s)">${svg.replace('viewBox="0 0 24 24"', 'x="100" y="100" width="824" height="824" viewBox="0 0 24 24"').replace('rx="5"', 'rx="5.4"')}</g></svg>`;
// An ICNS is a list of typed chunks, and each of these types holds a PNG.
const types = [
  ["icp4", 16],
  ["icp5", 32],
  ["ic11", 32],
  ["icp6", 48],
  ["ic12", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic13", 256],
  ["ic09", 512],
  ["ic14", 512],
  ["ic10", 1024],
];
const chunks = [];
for (const [type, size] of types) {
  const data = await png(size, false, mac);
  const head = Buffer.alloc(8);
  head.write(type, 0, "ascii");
  head.writeUInt32BE(data.length + 8, 4);
  chunks.push(head, data);
}
const body = Buffer.concat(chunks);
const icns = Buffer.alloc(8);
icns.write("icns", 0, "ascii");
icns.writeUInt32BE(body.length + 8, 4);
writeFileSync(
  "clients/valise-mac/Bundle/AppIcon.icns",
  Buffer.concat([icns, body]),
);
await browser.close();
