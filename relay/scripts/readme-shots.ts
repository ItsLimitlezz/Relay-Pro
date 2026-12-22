// Takes the README's screenshots (docs/images/screens/) of the real app with made-up data:
//
//   npm run readme:shots        (needs `npm run setup-tools` and Playwright's Chromium)
//
// A throwaway Relay with its Studio (temp data dir, free ports, TLS off) gets two FFmpeg feeds and
// sends them to a fake RTMP platform on this machine: no account, no real platform. Its Custom RTMP
// destinations are shown as Twitch, YouTube… and the chat is made up, both only in the browser
// (Playwright rewrites what the page receives), so the server never tries to reach a platform.

import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { build } from 'vite';
import type { Account, ChatAlert, ChatMessage } from '../shared/types.js';
import { startFakeIngest } from '../server/src/media/rtmp-test-server.js';

/** The page's document, inside page.evaluate() callbacks (they run in the page, not in Node). */
declare const document: { fonts: { ready: Promise<unknown> }; images: Iterable<{ complete: boolean }> };

const OUT = path.resolve('..', 'docs', 'images', 'screens');
const OVERALL_TIMEOUT_MS = 240_000;
const children = new Set<ChildProcess>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PLATFORMS = [
  { id: 'twitch', name: 'Twitch', feed: 'landscape', viewers: 214 },
  { id: 'youtube', name: 'YouTube', feed: 'landscape', viewers: 96 },
  { id: 'kick', name: 'Kick', feed: 'landscape', viewers: 41 },
  { id: 'instagram', name: 'Instagram', feed: 'vertical', viewers: 78 },
  { id: 'tiktok', name: 'TikTok', feed: 'vertical', viewers: 133 },
] as const;
type Shown = (typeof PLATFORMS)[number];
type ShownId = Shown['id'];

// ---------------------------------------------------------------------------
// Made-up data (browser only)
// ---------------------------------------------------------------------------

const COLORS = ['#ff7ab8', '#7ad7ff', '#ffd166', '#9be564', '#c9a2ff', '#ff9f6b', '#6be0c5'];
type Line = [platform: ShownId, name: string, text: string, more?: ChatAlert['kind'] | 'join', alert?: Partial<ChatAlert>];
const LINES: Line[] = [
  ['twitch', 'nightowl_dj', 'evening everyone'],
  ['youtube', 'Maple Beats', 'sound is perfect tonight'],
  ['instagram', 'luna.frames', 'luna.frames joined', 'join'],
  ['tiktok', 'sunny.side.b', 'sunny.side.b joined', 'join'],
  ['kick', 'kick_flip_99', 'that intro was so smooth'],
  ['twitch', 'velvet_static', 'followed', 'follow'],
  ['twitch', 'velvet_static', 'first time here, loving it already'],
  ['tiktok', 'cassette.kid', 'what track is this?'],
  ['youtube', 'Harbour Lights', 'watching from Halifax!'],
  ['instagram', 'studio.fern', 'studio.fern joined', 'join'],
  ['twitch', 'nightowl_dj', 'the new camera looks great'],
  ['kick', 'low_end_theo', 'turn it up'],
  ['twitch', 'paperplane', 'subscribed for 6 months', 'subscription', { amount: { unit: 'months', value: 6 }, tier: '1000' }],
  ['youtube', 'Maple Beats', 'six months, nice one'],
  ['tiktok', 'neon.noor', 'neon.noor joined', 'join'],
  ['instagram', 'luna.frames', 'this mix is unreal'],
  ['kick', 'kick_flip_99', 'is there a setlist somewhere?'],
  ['twitch', 'velvet_static', 'he always posts it after the show'],
  ['twitch', 'moonbase_mia', 'gifted 5 subs', 'gift', { amount: { unit: 'count', value: 5 } }],
  ['twitch', 'paperplane', 'thank you Mia!!'],
  ['instagram', 'olive.tapes', 'olive.tapes joined', 'join'],
  ['tiktok', 'cassette.kid', 'the vertical view is so clean'],
  ['youtube', 'Harbour Lights', 'please play the one from last week'],
  ['kick', 'dusty_vinyl', 'is raiding with 42 viewers', 'raid', { amount: { unit: 'viewers', value: 42 } }],
  ['kick', 'dusty_vinyl', 'hello from the kitchen session!'],
  ['twitch', 'nightowl_dj', 'welcome raiders'],
  ['tiktok', 'sunny.side.b', 'dancing in my living room'],
  ['instagram', 'studio.fern', 'those lights 😍'],
  ['youtube', 'Rosa K', 'best Friday in a while', 'superchat', { amount: { unit: 'currency', value: '5.00', currency: 'USD' } }],
  ['twitch', 'moonbase_mia', 'here comes the drop'],
  ['tiktok', 'river.loops', 'river.loops joined', 'join'],
  ['kick', 'low_end_theo', 'THERE it is'],
  ['youtube', 'Maple Beats', 'ok that transition was perfect'],
  ['instagram', 'olive.tapes', 'saving this one for the drive home'],
];

type Ids = Map<string, Shown>;

function fakeChat(ids: Ids, profileId: string): ChatMessage[] {
  const destinationOf = new Map([...ids].map(([id, p]) => [p.id, id]));
  const names = [...new Set(LINES.map((l) => l[1]))];
  const start = Date.now() - 6 * 60_000;
  return LINES.map(([platform, name, text, more, alert], i) => ({
    id: `shot-${i + 1}`,
    platform,
    destinationId: destinationOf.get(platform)!,
    profileId,
    author: { name, color: COLORS[names.indexOf(name) % COLORS.length]! },
    text,
    ts: new Date(start + (i * 6 * 60_000) / LINES.length).toISOString(),
    kind: more ? 'event' : 'message',
    ...(more === 'join' ? { join: true } : more ? { alert: { kind: more, user: { name }, ...alert } } : {}),
  }));
}

/** The page's copy of what Relay sends: the custom destinations as the platforms they stand for. */
function disguise(value: unknown, ids: Ids): unknown {
  if (Array.isArray(value)) return value.map((v) => disguise(v, ids));
  if (typeof value !== 'object' || value === null) return value;
  const o = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, disguise(v, ids)]));
  const shown = ids.get(String(o.destinationId ?? o.id));
  if (!shown) return o;
  if ('platform' in o) o.platform = shown.id;
  if ('accountId' in o) o.accountId = `shot-${shown.id}`;
  if (o.phase === 'live') o.viewers = shown.viewers;
  return o;
}

/** The accounts those destinations would be linked to. */
function fakeAccounts(): Account[] {
  const at = new Date(Date.now() - 30 * 86_400_000).toISOString();
  return PLATFORMS.map((p) => ({ id: `shot-${p.id}`, profileId: 'default', platform: p.id, label: 'Friday Night Live', status: 'connected', statusMessage: null, options: {}, createdAt: at, updatedAt: at }));
}

/** The Studio sums Relay's destinations up per platform ("Other" for custom ones): the same there. */
function disguiseStudio(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(disguiseStudio);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const custom = k === 'platforms' && Array.isArray(v) ? (v as { platform?: string; live?: boolean }[]).find((p) => p?.platform === 'custom') : null;
      return [k, custom ? PLATFORMS.map((p) => ({ ...custom, platform: p.id, ...(custom.live ? { viewers: p.viewers } : {}) })) : disguiseStudio(v)];
    }),
  );
}

async function installFakeData(page: Page, ids: Ids): Promise<void> {
  await page.route(
    // Not the Studio's event stream: it never ends, so it can't be fetched whole.
    (url) => url.pathname.startsWith('/api/') || /^\/studio\/api\/v1\/(overlays|shows|streams)\b/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/accounts') return route.fulfill({ json: fakeAccounts() });
      const res = await route.fetch();
      if (!/json/.test(res.headers()['content-type'] ?? '')) return route.fulfill({ response: res });
      return route.fulfill({ response: res, json: pathname.startsWith('/studio/') ? disguiseStudio(await res.json()) : disguise(await res.json(), ids) });
    },
  );
  await page.routeWebSocket(
    (url) => url.pathname === '/api/ws',
    (ws) => {
      const server = ws.connectToServer();
      server.onMessage((data) => {
        const msg = disguise(JSON.parse(data.toString()), ids) as { type: string; chat?: ChatMessage[]; session?: { profileId?: string } };
        if (msg.type === 'hello') msg.chat = fakeChat(ids, msg.session?.profileId ?? 'default');
        ws.send(JSON.stringify(msg));
      });
    },
  );
}

/** Sample overlays and shows, through the Studio's own API and the signed-in page. */
async function fillStudio(page: Page): Promise<void> {
  const day = (plus: number) => new Date(Date.now() + plus * 86_400_000).toISOString().slice(0, 10);
  const friday = (5 - new Date().getUTCDay() + 7) % 7;
  const chat = { id: 'com.dprtmnt.chat', version: '1.0.0' };
  const show = { timezone: 'America/Toronto', dayBoundary: '12:00' };
  const items: [string, unknown][] = [
    ['overlays', { slug: 'friday-chat', template: chat }],
    ['overlays', { slug: 'friday-alerts', template: { id: 'com.dprtmnt.alerts', version: '1.0.0' } }],
    ['overlays', { slug: 'friday-takeover', template: { id: 'com.dprtmnt.takeover', version: '1.1.0' } }],
    ['overlays', { slug: 'kitchen-chat', template: chat, connections: [] }],
    ['shows', {
      ...show, name: 'Friday Night Live', overlays: ['friday-chat', 'friday-alerts', 'friday-takeover'], date: day(friday), goLive: '21:00',
      lineup: [{ time: '21:00', name: 'Night Owl' }, { time: '22:00', name: 'Maple Beats' }, { time: '23:00', name: 'Luna Frames', headliner: true }, { time: '00:00', name: 'Kick Flip', closer: true }],
    }],
    ['shows', { ...show, name: 'Kitchen Sessions', overlays: ['kitchen-chat'], date: day(friday + 2), goLive: '18:00' }],
  ];
  await page.evaluate(async (list) => {
    const { csrf } = (await (await fetch('/studio/api/v1/auth/session')).json()) as { csrf: string };
    for (const [what, body] of list) {
      const res = await fetch(`/studio/api/v1/${what}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-skp-csrf': csrf }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${what}: ${res.status} ${await res.text()}`);
    }
  }, items);
}

// ---------------------------------------------------------------------------
// The rig
// ---------------------------------------------------------------------------

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  process.stdout.write(`- ${name} ... `);
  try {
    const result = await fn();
    console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return result;
  } catch (err) {
    console.log('FAILED');
    throw err;
  }
}

async function until<T>(check: () => Promise<T | null | undefined | false>, timeoutMs: number, what: string): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess & { out: string[] } {
  const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }) as ChildProcess & { out: string[] };
  child.out = [];
  const keep = (d: Buffer) => {
    child.out.push(...d.toString().split('\n').filter(Boolean));
    child.out.splice(0, Math.max(0, child.out.length - 400));
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function stopChildren(): Promise<void> {
  for (const c of children) c.kill('SIGTERM');
  await until(async () => children.size === 0, 10_000, 'the processes to stop').catch(() => undefined);
  for (const c of children) c.kill('SIGKILL');
}

/**
 * An OBS stand-in: moving colors, H.264 with 2 s keyframes, AAC. Drawn once into a short file and
 * sent in a loop, so a slow or busy computer still sends it at full speed.
 */
async function publish(ffmpeg: string, url: string, size: string, file: string): Promise<void> {
  const draw = run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-f', 'lavfi', '-i', `gradients=size=${size}:rate=30:speed=0.02:c0=0x1b1040:c1=0x6d3bff:c2=0x12d8fa:c3=0xff3d81:nb_colors=4:duration=8`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8',
    // Constant bitrate: a smooth picture would otherwise report next to nothing.
    '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '6000k', '-minrate', '6000k', '-maxrate', '6000k', '-bufsize', '6000k', '-x264-params', 'nal-hrd=cbr', '-bf', '0',
    '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', file,
  ]);
  const code = await new Promise<number | null>((resolve) => draw.on('exit', resolve));
  if (code !== 0) throw new Error(`FFmpeg could not draw the test picture: ${draw.out.join(' ')}`);
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-re', '-stream_loop', '-1', '-i', file, '-c', 'copy', '-f', 'flv', url]);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(async () => void (await document.fonts.ready));
  await until(() => page.evaluate(() => [...document.images].every((i) => i.complete)), 10_000, 'the images');
  await sleep(700); // transitions
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  const { size } = await fs.stat(file);
  if (size < 20_000 || size > 1_500_000) throw new Error(`${name}.png is ${size} bytes`);
}

async function main(): Promise<void> {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const mediamtx = process.env.MEDIAMTX_BIN ?? path.resolve('tools', `mediamtx${exe}`);
  const ffmpeg = process.env.FFMPEG_BIN ?? path.resolve('tools', `ffmpeg${exe}`);
  for (const bin of [mediamtx, ffmpeg]) if (!existsSync(bin)) throw new Error(`${bin} not found; run \`npm run setup-tools\` first`);
  const [webPort, rtmpPort, apiPort, hlsPort, overlayPort] = await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort()]);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-readme-shots-'));
  const webDir = path.join(dataDir, 'web');
  const base = `http://127.0.0.1:${webPort}`;
  const sink = await startFakeIngest();
  // Only the connection matters: drop what arrives, so memory stays flat.
  const trim = setInterval(() => sink.messages.splice(0), 2000);
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  let relay: (ChildProcess & { out: string[] }) | null = null;

  try {
    await fs.mkdir(OUT, { recursive: true });
    await step('build the web UI', () => build({ configFile: path.resolve('vite.config.ts'), logLevel: 'silent', build: { outDir: webDir, emptyOutDir: true } }));

    relay = await step('start Relay with its Studio', async () => {
      const r = run(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
        DATA_DIR: dataDir, WEB_DIR: webDir, TLS_MODE: 'off', WEB_PORT: String(webPort), HTTP_PORT: '0', RTMP_PORT: String(rtmpPort),
        MEDIAMTX_API_PORT: String(apiPort), MEDIAMTX_HLS_PORT: String(hlsPort), MEDIAMTX_BIN: mediamtx, FFMPEG_BIN: ffmpeg,
        OVERLAY_DIR: path.resolve('..', 'overlay'), OVERLAY_PORT: String(overlayPort), SKP_HOST: '127.0.0.1', LOG_LEVEL: 'info',
      });
      await until(async () => (await fetch(`${base}/api/setup/status`)).ok, 60_000, 'Relay to answer');
      return r;
    });

    let cookie = '';
    let csrf = '';
    const api = async <T>(method: string, route: string, body?: unknown): Promise<T> => {
      const res = await fetch(`${base}${route}`, {
        method,
        headers: { cookie: `ctd_session=${cookie}`, ...(csrf ? { 'x-csrf-token': csrf } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      cookie = /ctd_session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? cookie;
      if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as T;
    };

    const ids: Ids = new Map();
    await step('set up: admin, destinations, title', async () => {
      const setupCode = await until(async () => relay!.out.map((l) => /"setupCode":"([A-Z0-9-]+)"/.exec(l)?.[1]).find(Boolean), 10_000, 'the setup code');
      const login = { username: 'alex', password: randomBytes(18).toString('base64url') };
      await api('POST', '/api/setup', { setupCode, ...login });
      csrf = (await api<{ csrfToken: string }>('POST', '/api/auth/login', login)).csrfToken;
      for (const p of PLATFORMS) {
        const d = await api<{ id: string }>('POST', '/api/destinations', { platform: 'custom', name: p.name, feed: p.feed, ingestUrl: `rtmp://127.0.0.1:${sink.port}/live`, streamKey: 'sim' });
        ids.set(d.id, p);
      }
      await api('PUT', '/api/session/title', { title: 'Friday Night Live · open decks' });
    });

    await step('go live to the fake platform', async () => {
      const { feeds } = await api<{ feeds: { feed: string; streamKey: string }[] }>('GET', '/api/ingest');
      await Promise.all(
        feeds.map((f) => publish(ffmpeg, `rtmp://127.0.0.1:${rtmpPort}/live/${f.streamKey}`, f.feed === 'vertical' ? '1080x1920' : '1920x1080', path.join(dataDir, `${f.feed}.flv`))),
      );
      type Session = { status: string; feeds: { online: boolean; video: { fps?: number } | null; bitrateKbps: number | null }[]; destinations: { phase: string }[] };
      const session = () => api<Session>('GET', '/api/session');
      await until(async () => (await session()).feeds.every((f) => f.online && f.video), 30_000, 'both feeds');
      if ((await session()).status === 'offline') await api('POST', '/api/session/start');
      await until(async () => {
        const s = await session();
        return s.destinations.length === PLATFORMS.length && s.destinations.every((d) => d.phase === 'live');
      }, 60_000, 'every destination to be live');
      await until(async () => (await session()).feeds.every((f) => f.video?.fps && (f.bitrateKbps ?? 0) > 5500), 60_000, 'the feeds to be measured');
    });

    const pageErrors: string[] = [];
    const open = async (options: Parameters<typeof browser.newContext>[0]) => {
      const context = await browser.newContext({ colorScheme: 'dark', deviceScaleFactor: 2, ...options });
      await context.addCookies([{ name: 'ctd_session', value: cookie, url: base, httpOnly: true, sameSite: 'Strict' }]);
      const page = await context.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await installFakeData(page, ids);
      return page;
    };
    const page = await open({ viewport: { width: 1440, height: 940 } });

    await step('fill the Studio', async () => {
      await until(async () => (await page.goto(`${base}/studio/`))?.ok(), 30_000, 'the Studio');
      await fillStudio(page);
    });
    const dashboardReady = async (p: Page) => {
      for (const feed of ['landscape', 'vertical']) await p.locator(`.feed-thumb.is-${feed} img`).waitFor({ timeout: 20_000 });
    };
    await step('dashboard', async () => {
      await page.goto(base);
      await dashboardReady(page);
      await page.locator('.chat-msg').first().waitFor();
      await shot(page, 'dashboard');
    });
    await step('chat, and each filter', async () => {
      await page.goto(`${base}/chat`);
      const lines = page.locator('.chat-msg');
      await lines.first().waitFor();
      await shot(page, 'chat');
      // The filter does what the README says: checked in the real page, not only in unit tests.
      const chip = (name: string) => page.getByRole('group', { name: 'Filter by type' }).getByRole('button', { name });
      const joins = page.locator('.chat-msg', { hasText: /joined$/ });
      const total = await lines.count();
      const joined = await joins.count();
      await chip('Joins').click();
      if ((await lines.count()) !== joined || joined === 0) throw new Error('Joins alone shows something else');
      await chip('Joins').click();
      await chip('Chat').click();
      await chip('Events').click();
      if ((await joins.count()) !== 0 || (await lines.count()) !== total - joined) throw new Error('Chat and Events should hide only the joins');
      await page.reload();
      await lines.first().waitFor();
      if ((await joins.count()) !== 0) throw new Error('the choice was not kept after a reload');
      await chip('Everything').click();
      if ((await lines.count()) !== total) throw new Error('Everything should show every line');
    });
    // Smaller from here: these pages are short, and the README shows them at half width.
    await page.setViewportSize({ width: 1280, height: 760 });
    await step('destinations', async () => {
      await page.goto(`${base}/destinations`);
      await page.getByText('TikTok').first().waitFor();
      await shot(page, 'destinations');
    });
    for (const [name, text] of [['live', 'Friday Night Live'], ['shows', 'Kitchen Sessions'], ['overlays', 'friday-chat'], ['templates', 'TAKEOVER']] as const) {
      await step(`studio: ${name}`, async () => {
        await page.goto(`${base}/studio/#/${name}`);
        await page.locator('main').getByText(text, { exact: false }).first().waitFor();
        await shot(page, name === 'templates' ? name : `studio-${name}`);
      });
    }
    await step('phone', async () => {
      const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await phone.goto(base);
      await dashboardReady(phone);
      await shot(phone, 'phone');
    });
    if (pageErrors.length) throw new Error(`page errors: ${pageErrors.join('; ')}`);
  } catch (err) {
    console.log((relay?.out ?? []).slice(-15).join('\n'));
    throw err;
  } finally {
    // Requests still in flight (the dashboard's pictures) would otherwise fail the run as they are cut off.
    for (const c of browser.contexts()) for (const p of c.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' });
    await browser.close();
    await stopChildren();
    clearInterval(trim);
    await sink.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

const abort = async (why: string) => {
  console.error(`FAIL: ${why}`);
  await stopChildren();
  process.exit(1);
};
process.on('SIGINT', () => void abort('stopped'));
setTimeout(() => void abort('took too long'), OVERALL_TIMEOUT_MS).unref();
main().then(
  () => {
    console.log(`PASS: ${OUT}`);
    process.exit(0);
  },
  (err: unknown) => abort(err instanceof Error ? err.message : String(err)),
);
