// DEV ONLY: rasterize media/icon.svg into the Marketplace icon media/icon.png (256x256, dark rounded tile).
//   node scripts/icon.mjs
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(join(root, 'media', 'icon.svg'), 'utf8')
  .replace('stroke="currentColor"', 'stroke="#e8eaf0"')
  .replace('width="24" height="24"', 'width="168" height="168"');
const html = `<html><body style="margin:0;background:transparent">
<div style="width:256px;height:256px;border-radius:48px;background:linear-gradient(160deg,#2a2c34,#16171b);display:flex;align-items:center;justify-content:center">${svg}</div></body></html>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.screenshot({ path: join(root, 'media', 'icon.png'), omitBackground: true });
await browser.close();
console.log('wrote media/icon.png');
