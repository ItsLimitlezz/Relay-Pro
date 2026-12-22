// The product's icons, all made from two drawings: web/icons/relay-pro.svg and relay-max.svg, the
// hub's (CTD-Software-Suite, Icons/Relay Pro and Icons/Relay Max), square to the edge.
//
//   npm run icons        (from relay/; needs Playwright's Chromium: npx playwright install chromium)
//
// Relay Pro's go to web/public/, at the addresses the pages name; Relay Max's, with the same names,
// to web/public/max/, which the server serves at those addresses in Relay Max (server/src/http/app.ts,
// maxIcons). Also the README's (docs/images/icons/) and GitHub's social preview (docs/images/social-preview.png).
// Change a drawing, run this, commit all.
// T3 Code shows the repository with web/public/favicon.svg: t3.json at the root names it (no copy to keep).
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

/** The page of GitHub's social preview (1280x640): the icon and the name on the drawing's dark blue. */
export function social(round) {
  const font = (file) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(RELAY, 'web/public/fonts', file)).toString('base64')})`;
  const dark = /stop-color="(#[0-9a-f]{6})"/.exec(round)[1];
  return `<style>
@font-face{font-family:H;font-weight:700;src:${font('SpaceGrotesk-Bold.woff2')}}
@font-face{font-family:H;font-weight:500;src:${font('SpaceGrotesk-Medium.woff2')}}
*{margin:0}body{width:1280px;height:640px;background:${dark};color:#fff;font-family:H,sans-serif;display:flex;align-items:center;justify-content:center;gap:72px}
svg{width:300px;height:300px;flex:none}h1{font-size:132px;line-height:1;font-weight:700;letter-spacing:-3px}
p{margin-top:28px;max-width:640px;font-size:34px;line-height:1.3;font-weight:500;color:#b9c6f5}
</style>${round}<div><h1>Relay Pro</h1><p>Stream everywhere, read one chat and run your show's graphics, from one server you own.</p></div>`;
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
      if (drawing === 'relay-pro') {
        // Uploaded by hand: the repository's Settings, General, Social preview.
        await page.setViewportSize({ width: 1280, height: 640 });
        await page.setContent(social(round));
        await page.evaluate(() => document.fonts.ready);
        fs.writeFileSync(path.join(RELAY, '../docs/images/social-preview.png'), await page.screenshot());
      }
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
