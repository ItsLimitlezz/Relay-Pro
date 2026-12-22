// The product's icons, all made from two drawings: web/icons/relay-pro.svg and relay-max.svg, the
// hub's (CTD-Software-Suite, Icons/Relay Pro and Icons/Relay Max), square to the edge.
//
//   npm run icons        (from relay/; needs Playwright's Chromium: npx playwright install chromium)
//
// Relay Pro's go to web/public/, at the addresses the pages name; Relay Max's, with the same names,
// to web/public/max/, which the server serves at those addresses in Relay Max (server/src/http/app.ts,
// maxIcons). Also the README's (docs/images/icons/). Change a drawing, run this, commit all.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const RELAY = fileURLToPath(new URL('..', import.meta.url));
const PRODUCTS = [
  { drawing: 'relay-pro', out: 'web/public' },
  { drawing: 'relay-max', out: 'web/public/max' },
];

/** The drawing with the corners of an app icon (a browser tab shows an icon as it is, square corners included). */
export function rounded(svg) {
  const square = '<rect width="1024" height="1024" fill="url(#bg)"/>';
  if (svg.split(square).length !== 2) throw new Error('the drawing has no background square to round');
  return svg.replace(square, '<rect width="1024" height="1024" rx="228" fill="url(#bg)"/>');
}

/** An .ico holding PNGs, for whatever asks for /favicon.ico without reading a page. */
export function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const draw = async (svg, size) => {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
      return page.screenshot({ omitBackground: true });
    };
    for (const { drawing, out } of PRODUCTS) {
      const square = fs.readFileSync(path.join(RELAY, 'web/icons', `${drawing}.svg`), 'utf8');
      const round = rounded(square);
      const dir = path.join(RELAY, out);
      fs.mkdirSync(dir, { recursive: true });
      const write = (name, data) => fs.writeFileSync(path.join(dir, name), data);
      write('favicon.svg', round);
      write('favicon.ico', ico([{ size: 32, png: await draw(round, 32) }, { size: 48, png: await draw(round, 48) }]));
      write('icon-192.png', await draw(round, 192));
      // Square ones: the phone cuts its own corners.
      write('icon-512.png', await draw(square, 512));
      write('icon-maskable.svg', square);
      write('apple-touch-icon.png', await draw(square, 180));
      fs.writeFileSync(path.join(RELAY, '../docs/images/icons', `${drawing}.png`), await draw(round, 256));
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
