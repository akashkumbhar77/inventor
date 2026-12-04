// Draws the shop's SME badge (from its A5 bill: "SME" in a dashed oval, bill red) as the counter's Windows icon.
// Run with `npx tsx build/make-icon.ts`; writes build/icon.ico (16–256 px) and build/icon.png (512 px).
// Rendered by Chromium with the shop's Martel typeface so the letters match the apps. Commit the outputs.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const font = readFileSync(resolve(here, '../node_modules/@fontsource/martel/files/martel-latin-800-normal.woff2')).toString('base64');

/** One square badge. Sizes below 128 px drop the dashed oval, which crowds the letters there. */
function badge(size: number): string {
  const s = size / 256;
  const oval = size >= 128
    ? `<div style="position:absolute;inset:${30 * s}px ${18 * s}px;border:${Math.max(2, 7 * s)}px dashed #fff;border-radius:50%"></div>`
    : '';
  const fontSize = size >= 128 ? 76 * s : size * 0.43;
  return `<div style="position:relative;width:${size}px;height:${size}px;border-radius:${size >= 48 ? 44 * s : size * 0.18}px;background:#b42318;overflow:hidden">
    ${oval}
    <div style="position:absolute;inset:0;display:grid;place-items:center;color:#fff;font:800 ${fontSize}px/1 Martel;letter-spacing:${size >= 48 ? 2 * s : -0.02 * size}px;padding-top:${size * 0.06}px">SME</div>
  </div>`;
}

async function render(size: number): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<style>@font-face{font-family:Martel;font-weight:800;src:url(data:font/woff2;base64,${font}) format('woff2')}
    html,body{margin:0;background:transparent}</style>${badge(size)}`);
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
  return png;
}

/** An .ico holding PNG images (supported by Windows Vista and later). */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(image => image.png)]);
}

const browser = await chromium.launch();
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = [];
for (const size of sizes) images.push({ size, png: await render(size) });
writeFileSync(resolve(here, 'icon.ico'), ico(images));
writeFileSync(resolve(here, 'icon.png'), await render(512));
await browser.close();
console.log(`build/icon.ico (${sizes.join(', ')} px) and build/icon.png (512 px) written`);
