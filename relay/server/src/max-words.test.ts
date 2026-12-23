// What Relay Max says instead of the engine's name: why a control connection was closed, its log and
// its audit log (max-words.ts). That every reason has a sentence is checked by scripts/max-words.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { FORBIDDEN } from '../../scripts/max-words-scan.js';
import { wordsFor } from '../../shared/words.js';
import { closeReason, LOCAL_UNREACHABLE_TEXT } from './api/obs-relay.js';
import { createLogBuffer } from './log-view.js';
import { MAX_REASONS, maxAuditEntry, maxLogText, maxReason, maxTemplateText } from './max-words.js';
import { studioUnavailablePage } from './studio/unavailable-page.js';

afterEach(() => wordsFor('pro'));

describe('why a control connection was closed', () => {
  it('is said without the engine’s name in Relay Max, and fits in a close frame', () => {
    wordsFor('max');
    for (const [pro, max] of MAX_REASONS) {
      expect(max).not.toMatch(FORBIDDEN);
      expect(maxReason(pro)).toBe(max);
      expect(closeReason(max)).toBe(max); // not cut
    }
  });

  it('is what it always was in Relay Pro', () => {
    for (const pro of MAX_REASONS.keys()) expect(maxReason(pro)).toBe(pro);
    expect(maxReason(LOCAL_UNREACHABLE_TEXT)).toContain('CTD OBS on the server');
    wordsFor('max');
    expect(maxReason('Relay is restarting.')).toBe('Relay is restarting.');
  });
});

describe('the page shown while the overlays are away', () => {
  it('leads back to the first page, by its name in each product', () => {
    expect(studioUnavailablePage('down').html).toContain('<a href="/">Back to the dashboard</a>');
    wordsFor('max');
    for (const why of ['down', 'off'] as const) {
      const { html } = studioUnavailablePage(why, 'Relay Max');
      expect(html).toContain('<a href="/">Back to the Studio</a>');
      expect(html).not.toMatch(FORBIDDEN);
    }
  });
});

describe('the log as Relay Max shows it', () => {
  it.each([
    ['CTD OBS (server): inputs it feeds changed', 'video: inputs it feeds changed'],
    ['obs proxy: CTD OBS Web not reachable (websocket)', 'video proxy: video not reachable (websocket)'],
    ['[obs-relay] phone connected to OBS through the relay', '[video-relay] phone connected to OBS through the relay'],
    ['profile=default fed by OBS: landscape', 'profile=default fed by OBS: landscape'],
    ['profile=default fed by the Switcher: landscape', 'profile=default fed by OBS: landscape'],
    ['a scene script (Advanced Scene Switcher) called', 'a scene script (Advanced Scene Switcher) called'],
    ['[studio-proxy] Studio (CTD Overlay) exited', '[overlays-proxy] overlays exited'],
    ['Studio: telling Overlay Relay’s users failed', 'overlays: telling Overlay Relay’s users failed'],
    ['obs uplink: the CTD OBS plugin connected', "video uplink: another computer's app connected"],
    ['X livestream started from Live Studio', 'X livestream started from Live Studio'],
    ['reading /data/obs-config/x and /obs/', 'reading /data/obs-config/x and /obs/'],
  ])('%s', (said, shown) => {
    expect(maxLogText(said)).toBe(shown);
  });

  it('is put into those words as it is kept', () => {
    const buffer = createLogBuffer();
    buffer.stream.write(`${JSON.stringify({ level: 40, time: 0, mod: 'obs', msg: 'CTD OBS stopped', name: 'Studio (CTD Overlay)' })}\n`);
    expect(buffer.tail(1)).toEqual(['1970-01-01T00:00:00.000Z WARN [video] video stopped {"name":"overlays"}']);
  });

  it('and so is an audit entry', () => {
    expect(maxAuditEntry({ id: 1, action: 'obs_relay.plugin_share_dropped', detail: 'OBS WebSocket share from Desk dropped' })).toEqual({ id: 1, action: 'video_relay.app_share_dropped', detail: 'video control share from Desk dropped' });
    expect(maxAuditEntry({ action: 'jobs.update', detail: null })).toEqual({ action: 'jobs.update', detail: null });
  });
});

it('a template describes itself to the first-start guide without this project’s own names', () => {
  expect(maxTemplateText('A timecode from CTD Relay, shown in OBS; never 0 (04 §4.12, H6).')).toBe('A timecode from Relay Max, shown in OBS; never 0.');
  expect(maxTemplateText('An OBS source, for the CTD OBS plugin.')).toBe('An OBS source, for OBS.');
});
