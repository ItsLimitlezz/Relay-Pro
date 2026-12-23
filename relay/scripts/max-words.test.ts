// What Relay Max says to a person, checked in the source (docs/relay-pro/ONE-SCREEN.md: "Every word
// is checked"): the web UI, what it shares with the server, and the server's messages. A word on the
// list (FORBIDDEN_IN_SOURCE) in a string Relay Max may show fails here, with its file and line. Write the
// string both ways, `IS_MAX ? '…' : '…'` in the web UI and `wordsAreMax() ? … : …` on the server;
// the OBS inside Relay Max is SWITCHER (shared/words.ts).
//
// The pages themselves are read in a browser by server/src/http/routes/max-words.ui.test.ts; the
// overlay half's pages by overlay/test/ui-relay-max-words.test.js.

import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as reasons from '../server/src/api/obs-reasons.js';
import { ARTICLE, FORBIDDEN, FORBIDDEN_IN_SOURCE, saidInMax } from './max-words-scan.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Files no person using Relay Max reads anything from. */
const NOT_READ: Readonly<Record<string, string>> = {
  'web/src/pages/settings/ObsTab.tsx': 'Relay Pro only: the "OBS setup" tab',
  'web/src/pages/settings/ObsWebhookCard.tsx': 'Relay Pro only: on the "OBS setup" tab',
  'server/src/http/routes/obs-webhooks.ts': 'Relay Pro only: the routes of that card',
  'server/src/import.ts': 'a command run by whoever moves a server',
  'server/src/media/mediamtx-config.ts': 'comments in a generated file',
  'server/src/db/database.ts': 'comments in SQL',
  'server/src/api/obs-reasons.ts': 'each has its Relay Max sentence (server/src/max-words.ts); checked below',
  'server/src/max-words.ts': 'the list of what is replaced',
  'server/src/platforms/max-words.ts': 'the list of what is replaced',
};
/** The same, by how the path starts: a command for whoever moves a server, and the reference for people who write programs. */
const NOT_READ_DIRS = ['server/src/moveover/', 'server/src/api/openapi'];

/** Declarations only Relay Pro uses, in files both products read. */
const PRO_ONLY: Readonly<Record<string, readonly string[]>> = {
  'web/src/pages/DashboardPage.tsx': ['FEED_HINT', 'KEYFRAME_FIX_PRO'],
  'web/src/pages/settings/ApiTab.tsx': ['obsTestText', 'ObsRelayCard'],
};

/** Single strings that stay, each with the reason. */
const ALLOWED: readonly { file: string; text: RegExp; why: string }[] = [
  { file: 'shared/words.ts', text: /^OBS$/, why: 'SWITCHER itself: Relay Max’s word' },
  { file: 'shared/shell.ts', text: /^Relay Pro$/, why: "the other product's name; PRODUCT_NAME picks" },
  { file: 'shared/types.ts', text: /OBS/, why: 'why a permission is sensitive, in Relay Pro; Relay Max has its own (ScopeUpgradesCard)' },
  { file: 'web/src/pages/SettingsPage.tsx', text: /^What is set once: the server, OBS/, why: 'SETTINGS_INTRO: only Relay Pro’s page has such a line' },
  { file: 'shared/shell.ts', text: /^(OBS setup|For OBS)$/, why: 'tabs of Relay Pro only (settingsTabsOf, shellFiles)' },
  { file: 'server/src/platforms/*/index.ts', text: /./, why: 'the platforms describe themselves in Relay Pro’s words; platforms/max-words.test.ts checks what Relay Max sends' },
  { file: 'server/src/platforms/*/info.ts', text: /\b[Tt]he dashboard\b/, why: 'the same' },
  { file: 'shared/shell.ts', text: /^[Dd]ashboard$/, why: 'Relay Pro’s menu item (SHELL_NAV); Relay Max’s menu has none' },
  { file: 'web/src/router.tsx', text: /^[Dd]ashboard$/, why: 'the same page’s name in the code, and its label in Relay Pro; in Relay Max it is "Status"' },
  { file: 'server/src/platforms/instagram/chat.ts', text: /^CTD Relay chat test/, why: 'TEST_COMMENT; Relay Max posts TEST_COMMENT_MAX' },
  { file: 'server/src/security/totp.ts', text: /^CTD Relay$/, why: 'TOTP_ISSUER, asked for in Relay Pro only' },
  { file: 'server/src/api/issues.ts', text: /Overlays in OBS stay/, why: 'studioDownText puts it into Relay Max’s words' },
  { file: 'server/src/api/dock-assets.ts', text: /^\(function \(\)/, why: 'a script, with comments; dock.test.ts reads it without them' },
  { file: 'server/src/api/hub.ts', text: /ctd-obs-plugin/, why: 'an example id, told to a program that sent a wrong one' },
  { file: 'server/src/api/v1-hub.ts', text: /^CTD Relay$/, why: 'what programs know the server as (API.md, pairing)' },
  { file: 'server/src/api/obs-relay.ts', text: /^(plugin$|OBS WebSocket share from|OBS relay: no route)/, why: 'a stored value; an audit entry, shown in Relay Max’s words (routes/audit.ts); a mistake in the code' },
  { file: 'server/src/api/v1-obs-socket.ts', text: /^(OBS WebSocket settings from|\/apps\/)/, why: 'an audit entry, the same; an address' },
  { file: 'server/src/api/obs-local.ts', text: /loopback/, why: 'a refusal of a wrong setting, thrown at start: only the log has it' },
  { file: 'server/src/studio/obs-link.ts', text: /loopback|hub/, why: 'the same' },
  { file: 'server/src/studio/config.ts', text: /^CTD Overlay was not found/, why: 'the same' },
  { file: 'server/src/studio/identity.ts', text: /identity secret/, why: 'the same' },
  { file: 'server/src/studio/internal-link.ts', text: /^Relay Pro Studio \(built in\)$/, why: 'the token’s name in Relay Pro; Relay Max has its own' },
  { file: 'server/src/studio/obs.ts', text: /^CTD OBS$/, why: 'OBS_NAME, for the log' },
  { file: 'server/src/studio/obs-proxy.ts', text: /^CTD OBS Web$/, why: 'for the log' },
  { file: 'server/src/studio/supervisor.ts', text: /^Studio \(CTD Overlay\)$/, why: 'for the log' },
  { file: 'server/src/main.ts', text: /./, why: 'what is said at start: the log' },
];
const allowed = (file: string, text: string): boolean => ALLOWED.some((a) => path.matchesGlob(file, a.file) && a.text.test(text));

const files = globSync(['web/src/**/*.{ts,tsx}', 'shared/**/*.ts', 'server/src/**/*.ts'], { cwd: ROOT })
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => !/\.test\.tsx?$|test-helpers\.tsx?$|\/obs-fake\//.test(f))
  .sort();

describe('What Relay Max says', () => {
  it('has none of the words a person never reads', () => {
    expect(files.length).toBeGreaterThan(300);
    const found: string[] = [];
    for (const file of files) {
      if (file in NOT_READ || NOT_READ_DIRS.some((dir) => file.startsWith(dir))) continue;
      for (const { text, line } of saidInMax(readFileSync(path.join(ROOT, file), 'utf8'), file, PRO_ONLY[file])) {
        const word = FORBIDDEN_IN_SOURCE.exec(text)?.[0];
        if (word && !allowed(file, text)) found.push(`${file}:${line}: "${word}" in: ${text.slice(0, 200)}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('calls the OBS inside it by its name, with no article', () => {
    const found = files.flatMap((file) => readFileSync(path.join(ROOT, file), 'utf8').split('\n').flatMap((line, i) => (ARTICLE.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])));
    expect(found).toEqual([]);
  });

  it('is read from files that are there (the lists above are up to date)', () => {
    const named = [...Object.keys(NOT_READ), ...Object.keys(PRO_ONLY), ...ALLOWED.map((a) => a.file)];
    expect(named.filter((f) => !files.some((file) => path.matchesGlob(file, f)))).toEqual([]);
  });

  it('covers every reason a control connection is closed with', async () => {
    const { MAX_REASONS } = await import('../server/src/max-words.js');
    for (const [name, text] of Object.entries(reasons)) if (FORBIDDEN_IN_SOURCE.test(text)) expect([name, MAX_REASONS.has(text)]).toEqual([name, true]);
  });
});

describe('Reading a source for it', () => {
  const said = (source: string, proOnly?: string[]) => saidInMax(source, 'x.tsx', proOnly).map((s) => s.text);

  it('leaves out what only Relay Pro says', () => {
    expect(said(`const a = IS_MAX ? 'max' : 'pro'; const b = !IS_MAX ? 'pro' : 'max too';`)).toEqual(['max', 'max too']);
    expect(said(`function f() { if (wordsAreMax()) return 'max'; return 'pro'; }`)).toEqual(['max']);
    expect(said(`const x = <p>{!IS_MAX && <b>pro</b>}{IS_MAX && <i>max</i>} both</p>;`)).toEqual(['max', 'both']);
    expect(said(`const OLD = 'pro'; const NEW = 'max';`, ['OLD'])).toEqual(['max']);
  });

  it('leaves out the log and types, and reads a template as one sentence', () => {
    expect(said("this.log.warn({ a: 1 }, 'to the log'); log[ok ? 'info' : 'warn']('to the log'); type T = 'word'; say(`Hello ${name}, hi`);")).toEqual(['Hello …, hi']);
  });

  it('knows the words', () => {
    for (const text of ['Open CTD OBS', 'the CTD OBS plugin', 'Open the OBS', 'The OBS shows', 'your OBS', 'an OBS dock', 'Add to the Switcher', 'the CTD Overlay', 'Relay Pro', 'an Aitum feed', 'a plug-in', 'e.g. 192.168.1.20', '10.0.0.5', "the Studio's overlays", 'Record on the dashboard', 'Dashboard']) expect(text).toMatch(FORBIDDEN);
    for (const text of ['Open OBS', "OBS's own page", 'the OBS page', 'the profile switcher', 'Advanced Scene Switcher', 'the Studio', 'YouTube Studio', 'obsolete', '198.51.100.20', 'version 10.2', 'Relay Max', 'your Kick dashboard', 'the Cloudflare dashboard', "Meta's dashboard", 'developer.spotify.com/dashboard']) expect(text).not.toMatch(FORBIDDEN);
    expect('Open OBS').toMatch(FORBIDDEN_IN_SOURCE);
  });
});
