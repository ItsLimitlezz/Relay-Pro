// The page a browser gets when it loads a page of the Studio (/studio/…) while Overlay can't be
// reached or the Studio is off (proxy.ts). Relay Pro's menu links to the Studio from every page, so
// a person can land here by a click: they are told in Relay Pro's name, with a way back, instead of
// the JSON a script gets. Static: nothing of the request is in it.

import crypto from 'node:crypto';
import { PRODUCT_NAME, STUDIO_SETTINGS_TITLE } from '../../../shared/shell.js';
import { wordsAreMax } from '../../../shared/words.js';

// Relay's Night and Paper (web/src/styles.css), enough for one message.
const STYLE = `:root{color-scheme:dark;--bg:#04070c;--panel:#08111a;--line:#1a2127;--text:#f2fbff;--muted:#8ba3af;--accent:#39e7ff}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f2fbff;--panel:#fff;--line:#cfdbe2;--text:#04070c;--muted:#4f6470;--accent:#00708a}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);color:var(--text);font:14px/1.55 ui-monospace,'SF Mono',Menlo,Consolas,monospace}
main{width:100%;max-width:520px;padding:24px;border:1px solid var(--line);border-radius:4px;background:var(--panel)}
.brand{margin:0 0 16px;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
h1{margin:0 0 12px;font-size:20px;line-height:1.3}
p{margin:0 0 12px}
a{color:var(--accent)}`;

const CSP = `default-src 'none'; style-src 'sha256-${crypto.createHash('sha256').update(STYLE).digest('base64')}'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export type StudioUnavailable = 'off' | 'down';

const words = (brand: string): Record<StudioUnavailable, { title: string; text: string; retry: boolean }> => ({
  down: {
    title: `${STUDIO_SETTINGS_TITLE} can't be reached right now`,
    text: `This part of ${brand} is starting again by itself. Streaming is not affected. This page tries again every few seconds.`,
    retry: true,
  },
  off: {
    title: `${STUDIO_SETTINGS_TITLE} are turned off on this server`,
    text: `An administrator turned this part of ${brand} off (STUDIO=off). Streaming is not affected.`,
    retry: false,
  },
});

/** The page and the headers that go with it. `brand`: the product's name on this server (Relay Pro or Relay Max). */
export function studioUnavailablePage(why: StudioUnavailable, brand: string = PRODUCT_NAME): { html: string; headers: Record<string, string> } {
  const { title, text, retry } = words(brand)[why];
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="dark light">${retry ? '<meta http-equiv="refresh" content="5">' : ''}<title>${title} · ${brand}</title>` +
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>${STYLE}</style></head>` +
    `<body><main><p class="brand">${brand}</p><h1>${title}</h1><p>${text}</p><p><a href="/">${wordsAreMax() ? 'Back to the Studio' : 'Back to the dashboard'}</a></p></main></body></html>`;
  return {
    html,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CSP,
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    },
  };
}
