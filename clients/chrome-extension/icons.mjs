#!/usr/bin/env node
/**
 * Render the extension's icons from the console's favicon, so the toolbar,
 * chrome://extensions and the Chrome Web Store show the same mark as the
 * browser tab. The PNGs are committed; run this only when public/favicon.svg
 * changes:
 *
 *   node clients/chrome-extension/icons.mjs
 *
 * The 16, 32 and 48 px icons fill their square. The 128 px icon is the store
 * and install-dialog icon: 96 px of artwork centred in 16 px of transparent
 * padding, as developer.chrome.com/docs/webstore/images asks.
 *
 * It also writes clients/valise/assets/icon.png, 512 px, the icon the Claude
 * and OpenAI plugin directories show (docs/operations/claude-plugin-directory.md).
 */
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const svg = await readFile(
  new URL("../../public/favicon.svg", import.meta.url),
  "utf8",
);
const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const icons = new URL("./icons/", import.meta.url);
const plugin = new URL("../valise/assets/", import.meta.url);
await mkdir(icons, { recursive: true });
await mkdir(plugin, { recursive: true });

const browser = await chromium.launch({ channel: "chromium", headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [size, art, path] of [
    [16, 16, new URL("icon-16.png", icons)],
    [32, 32, new URL("icon-32.png", icons)],
    [48, 48, new URL("icon-48.png", icons)],
    [128, 96, new URL("icon-128.png", icons)],
    [512, 512, new URL("icon.png", plugin)],
  ]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<body style="margin:0;background:transparent;display:grid;place-items:center;width:${size}px;height:${size}px"><img src="${source}" width="${art}" height="${art}"></body>`,
      { waitUntil: "domcontentloaded", timeout: 120_000 },
    );
    await page.locator("img").evaluate((img) => img.decode());
    await page.screenshot({
      path: path.pathname,
      omitBackground: true,
    });
  }
} finally {
  await browser.close();
}
console.log(
  "Icons in clients/chrome-extension/icons/ and clients/valise/assets/.",
);
