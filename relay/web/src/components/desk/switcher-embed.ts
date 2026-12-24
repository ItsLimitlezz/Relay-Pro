// Relay Max: what makes the Switcher's own page (/obs/) a part of the Studio when it is shown inside
// it (DeskSwitcher.tsx). The page is asked for as /obs/?embed=1: no header, no footer, no margin,
// and links that leave it open in the whole window. The page of an older build doesn't know that
// address and draws the header it draws on its own; so the same is done from here as well, through
// the frame, which is of this origin. Where the page does it itself, nothing here changes anything.

/** Added to the framed page's own styles. A class the page doesn't have is no harm. */
export const EMBED_CSS = `
html, html.supervised, html.relay-shell {
  --topbar-h: 0px !important;
  --pro-bar-h: 0px !important;
  --pro-nav-h: 0px !important;
  --pro-topbar-h: 0px !important;
  --chrome-h: 0px !important;
}
html, body { margin: 0 !important; }
#topbar, .topbar, .pro-topbar, .pro-banners, .pro-app-footer, footer.foot { display: none !important; }
`;

export const SWITCHER_EMBED_URL = '/obs/?embed=1';

/** What the frame holds: the Switcher's page, an answer that is no page (signed out, video gone), or some other page. */
export type FrameHolds = 'switcher' | 'answer' | 'elsewhere' | 'nothing';

export function frameHolds(doc: Pick<Document, 'contentType' | 'URL'> | null, origin: string): FrameHolds {
  if (!doc) return 'elsewhere'; // refused by its own rules, or another origin: the browser shows an error in its place
  if (doc.URL === 'about:blank') return 'nothing';
  let url: URL;
  try {
    url = new URL(doc.URL);
  } catch {
    return 'elsewhere';
  }
  if (url.origin !== origin || !isSwitcherPath(url.pathname)) return 'elsewhere';
  return doc.contentType === 'text/html' ? 'switcher' : 'answer';
}

/**
 * How far the page has come. It opens as the page it is on its own, with a sign-in that is for nobody
 * here ('own'). Its server tells it that Relay runs it, and from then on it says itself what it waits
 * for ('ours'). With the video in it, it is there ('in'), and so is a page that has no such sign-in.
 * A script or an answer that got lost on the way leaves it at 'own' for good.
 */
export type PageIs = 'own' | 'ours' | 'in';

export function pageIs(doc: Pick<Document, 'documentElement' | 'body' | 'getElementById'>): PageIs {
  if (!doc.getElementById('signin') || doc.body.classList.contains('signed-in')) return 'in';
  return doc.documentElement.classList.contains('supervised') ? 'ours' : 'own';
}

/**
 * Whether the page looks after its own opening: its server wrote into it that Relay runs it. It never
 * shows its sign-in then, asks again for an answer that got lost, and loads itself again when a script
 * did. To load it again from here would only start it over.
 */
export function looksAfterItself(doc: Pick<Document, 'documentElement'>): boolean {
  return doc.documentElement.hasAttribute('data-by-relay');
}

/**
 * Calls `show` as soon as the page is there, or after `ms` when by then it can say itself what it
 * waits for; `lost` when after `ms` it still is what it is on its own. A page that looks after itself
 * is given four times as long, and is watched on after `lost`: it is shown when it gets there after
 * all. Returns what ends the wait.
 */
export function whenThere(doc: Document, ms: number, show: () => void, lost: () => void): () => void {
  if (pageIs(doc) === 'in') {
    show();
    return () => {};
  }
  const itself = looksAfterItself(doc);
  const watch = new MutationObserver(() => {
    if (pageIs(doc) !== 'in') return;
    stop();
    show();
  });
  let looks = itself ? 4 : 1;
  const look = () => {
    const own = pageIs(doc) === 'own';
    if (!own || !itself) stop();
    else timer = setTimeout(look, ms);
    if (!own) show();
    else if (--looks === 0) lost();
  };
  let timer = setTimeout(look, ms);
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
  };
  for (const e of [doc.documentElement, doc.body]) watch.observe(e, { attributes: true, attributeFilter: ['class'] });
  return stop;
}

function isSwitcherPath(pathname: string): boolean {
  return pathname === '/obs' || pathname.startsWith('/obs/');
}

/** An address the framed page wants to go to that is not the Switcher's: it takes the whole window. Null: it stays in the frame. */
export function leavesFrame(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null; // blob:, data:, mailto:
    return url.origin === new URL(base).origin && isSwitcherPath(url.pathname) ? null : url.href;
  } catch {
    return null;
  }
}

/** The Navigation API, where the browser has it: it says where a script in the page is going. */
interface NavigateEventLike extends Event {
  destination: { url: string };
  downloadRequest: string | null;
}

/** Makes the framed page a part of this one. `leave` opens an address in the whole window. */
export function embed(win: Window, leave: (url: string) => void): void {
  const doc = win.document;
  const Sheet = (win as Window & { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
  try {
    if (Sheet && 'adoptedStyleSheets' in doc) {
      const sheet = new Sheet();
      sheet.replaceSync(EMBED_CSS);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    }
  } catch {
    // A browser without it shows the page with its own header.
  }
  doc.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // Not instanceof Element: the page's elements are of its own window.
    const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link || (link.target !== '' && link.target !== '_self') || link.hasAttribute('download')) return;
    const to = leavesFrame(link.href, doc.baseURI);
    if (!to) return;
    e.preventDefault();
    leave(to);
  });
  const navigation = (win as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('navigate', (event) => {
    const e = event as NavigateEventLike;
    if (!e.cancelable || e.downloadRequest !== null) return;
    const to = leavesFrame(e.destination.url, doc.baseURI);
    if (!to) return;
    e.preventDefault();
    leave(to);
  });
}
