// Relay Max, build step 4 (docs/relay-pro/ONE-APP.md): the Video chip, the engine's new numbers
// on the Video card, the log view, the Health and logs tab (Relay Max only) and the frames-drawn
// warning on the landscape feed card. Views and pure helpers, with fixed statuses.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ServerObsHealth, ServerObsStatus, SystemLogsResponse } from '@shared/server-obs';
import type { FeedState } from '@shared/types';
import { FeedCard } from '../pages/DashboardPage';
import { LOGS_MASKED_NOTE, LogsCardView, logText } from '../pages/settings/HealthTab';
import { settingsTab, settingsTabs } from '../pages/settings/settings-helpers';
import { drawnFrames, formatMemory, formatRenderTime, OLDER_VIDEO_NUMBERS, olderVideoNumbers, recordingValue, serverObsLoading, videoChip, type ServerObsSnapshot } from '../state/server-obs';
import { ServerObsCardView } from './ServerObsCard';
import { VIDEO_CHIP_TO, VideoChipView } from './VideoChip';

const noop = () => undefined;
const health: ServerObsHealth = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 20, skippedFrames: 0, at: '2026-12-16T00:00:05.000Z' };
const running: ServerObsStatus = { enabled: true, forced: false, setting: true, state: 'running', restarts: 0, crashes: 0, problem: null, since: '2026-12-16T00:00:00.000Z', health, profileId: 'default' };
const st = (over: Partial<ServerObsStatus> = {}): ServerObsStatus => ({ ...running, ...over });
const NOW = Date.parse(running.since) + 60_000;

describe('the Video chip', () => {
  it('one of five words for each state, and nothing while video is switched off', () => {
    const word = (s: ServerObsStatus | null) => videoChip(s, NOW)?.label ?? null;
    expect(word(st())).toBe('Running');
    expect(word(st({ state: 'starting', health: null }))).toBe('Starting');
    expect(word(st({ state: 'restarting', health: null }))).toBe('Restarting');
    expect(word(st({ state: 'stopped', health: null, problem: 'stopped by an administrator; start video to run it again' }))).toBe('Stopped');
    expect(word(st({ state: 'stopped', health: null, problem: 'The video engine was not found' }))).toBe('Problem');
    expect(word(st({ health: { ...health, ok: false, obs: 'crashed' } }))).toBe('Problem');
    expect(word(st({ health: { ...health, ok: false } }))).toBe('Problem');
    // The engine answers and OBS inside it is still loading: a normal start, for the first minutes.
    const loading = st({ since: '2026-12-16T00:00:00.000Z', health: { ...health, ok: false, obs: 'starting' } });
    expect(serverObsLoading(loading, Date.parse('2026-12-16T00:00:40.000Z'))).toBe(true);
    expect(videoChip(loading, Date.parse('2026-12-16T00:00:40.000Z'))).toMatchObject({ label: 'Starting', pulse: true, quiet: false });
    // Still loading after three minutes: that is a problem, and the chip says so.
    expect(serverObsLoading(loading, Date.parse('2026-12-16T00:03:01.000Z'))).toBe(false);
    expect(videoChip(loading, Date.parse('2026-12-16T00:03:01.000Z'))?.label).toBe('Problem');
    expect(serverObsLoading(st(), NOW)).toBe(false);
    expect(serverObsLoading(st({ state: 'starting', health: null }), NOW)).toBe(false);
    expect(word(st({ health: null }))).toBe('Problem'); // runs, but has not answered for a minute
    expect(word(st({ enabled: false, state: 'disabled', health: null }))).toBeNull();
    expect(word(null)).toBeNull();
    // Only "Running" is quiet: the chip may step back on a narrow screen then, never otherwise.
    expect(videoChip(st(), NOW)?.quiet).toBe(true);
    expect(videoChip(st({ state: 'starting', health: null }), NOW)?.quiet).toBe(false);
  });

  it('for an admin it opens Settings › Health and logs; for anyone else it is a status, not a link', () => {
    const admin = renderToStaticMarkup(<VideoChipView ui={videoChip(st({ state: 'restarting', health: null }), NOW)} isAdmin />);
    expect(VIDEO_CHIP_TO).toBe('/settings?tab=health');
    expect(admin).toMatch(/^<a [^>]*href="\/settings\?tab=health"/);
    expect(admin).toContain('aria-label="Video: Restarting"');
    expect(admin).toContain('class="live-pill video-chip is-warn"');
    expect(admin).toContain('<span class="video-chip-name">Video</span><span class="video-chip-state">Restarting</span>');
    const operator = renderToStaticMarkup(<VideoChipView ui={videoChip(st(), NOW)} isAdmin={false} />);
    expect(operator).toMatch(/^<span [^>]*role="status"/);
    expect(operator).not.toContain('href=');
    expect(operator).toContain('aria-label="Video: Running"');
    expect(operator).toContain('is-quiet');
    expect(renderToStaticMarkup(<VideoChipView ui={null} isAdmin />)).toBe('');
    expect(admin + operator).not.toMatch(/\bOBS\b/);
  });
});

describe('the engine\'s new numbers on the Video card', () => {
  const card = (data: ServerObsStatus) => {
    const snap: ServerObsSnapshot = { data, available: true, error: null, loading: false };
    return renderToStaticMarkup(<ServerObsCardView on snap={snap} isAdmin profileName={() => 'Main'} autoGoLive={false} onRestart={noop} now={NOW} />);
  };

  it('time to draw a frame, frames drawn and encoded late, memory and the recording, when the engine says them', () => {
    const out = card(st({ health: { ...health, renderTimeMs: 4.26, renderLagged: 12, encodeLagged: 0, memoryMb: 1536, record: { active: true, paused: false, timecode: '00:12:34.567' } } }));
    expect(out).toContain('<dt>Time to draw a frame</dt><dd>4.3 ms</dd>');
    expect(out).toContain('<dt>Frames drawn late</dt><dd class="text-warn">12</dd>');
    expect(out).toContain('<dt>Frames encoded late</dt><dd>0</dd>');
    expect(out).toContain('<dt>Memory</dt><dd>1.5 GB</dd>');
    expect(out).toContain('<dt>Recording</dt><dd>Recording 00:12:34</dd>');
  });

  it('the rows are always there, with a dash until the engine says them, so the card keeps its height', () => {
    const out = card(st());
    for (const label of ['Time to draw a frame', 'Frames drawn late', 'Frames encoded late', 'Memory', 'Recording']) expect(out).toContain(`<dt>${label}</dt><dd>—</dd>`);
    // An engine that reports, but none of these: said once, so the dashes are not read as broken or "not yet".
    expect(out).toContain('data-testid="server-obs-older-numbers"');
    expect(OLDER_VIDEO_NUMBERS).toBe('This version of video doesn’t report the time to draw a frame, late frames, memory or the recording. They show once video is updated.');
    expect(olderVideoNumbers(health)).toBe(true);
    // One of them reported is enough to say nothing: an engine that has them, with the rest still on the way.
    expect(olderVideoNumbers({ ...health, memoryMb: 900 })).toBe(false);
    expect(olderVideoNumbers({ ...health, record: { active: false, paused: false, timecode: '00:00:00.000' } })).toBe(false);
    expect(olderVideoNumbers(null)).toBe(false);
    expect(card(st({ health: { ...health, renderTimeMs: 4.2 } }))).not.toContain('server-obs-older-numbers');
    // Before the status is read too: the same rows, the same dashes.
    const waiting = renderToStaticMarkup(<ServerObsCardView on snap={{ data: null, available: true, error: null, loading: true }} isAdmin profileName={() => 'Main'} autoGoLive={false} onRestart={noop} now={NOW} />);
    for (const label of ['Time to draw a frame', 'Frames drawn late', 'Frames encoded late', 'Memory', 'Recording']) expect(waiting).toContain(`<dt>${label}</dt><dd>—</dd>`);
  });

  it('the formats', () => {
    expect([formatRenderTime(0), formatRenderTime(33.333), formatRenderTime(null)]).toEqual(['0 ms', '33.3 ms', '—']);
    expect([formatMemory(640), formatMemory(1024), formatMemory(2600), formatMemory(undefined)]).toEqual(['640 MB', '1 GB', '2.5 GB', '—']);
    expect(recordingValue({ active: false, paused: false, timecode: '' })).toBe('Not recording');
    expect(recordingValue({ active: true, paused: true, timecode: '00:01:02.345' })).toBe('Paused at 00:01:02');
    expect(recordingValue({ active: true, paused: false, timecode: '' })).toBe('Recording');
    expect(recordingValue(undefined)).toBe('—');
  });
});

describe('the log view', () => {
  const data: SystemLogsResponse = { relay: ['2026-12-18T02:00:00.000Z INFO started', '2026-12-18T02:00:01.000Z WARN [obs] push to rtmp://[address] failed'], video: ['02:00:00.001: first', '02:00:00.002: second'], videoError: null };
  const view = (over: Partial<Parameters<typeof LogsCardView>[0]> = {}) => renderToStaticMarkup(<LogsCardView data={data} error={null} loading={false} source="relay" onSource={noop} onRefresh={noop} {...over} />);

  it('Relay\'s lines or the video engine\'s, one at a time, in a box that scrolls and can be reached by keyboard', () => {
    const relay = view();
    expect(relay).toContain(`own log and of the video log. ${LOGS_MASKED_NOTE}`);
    expect(relay).toContain('<pre class="log-view" tabindex="0" aria-label="Relay log">2026-12-18T02:00:00.000Z INFO started\n2026-12-18T02:00:01.000Z WARN [obs] push to rtmp://[address] failed</pre>');
    expect(relay).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>Relay</);
    const video = view({ source: 'video' });
    expect(video).toContain('<pre class="log-view" tabindex="0" aria-label="Video log">02:00:00.001: first\n02:00:00.002: second</pre>');
    expect(relay).toContain('Refresh');
  });

  it('says why there are no lines instead of showing an empty box', () => {
    expect(logText({ ...data, video: null, videoError: 'Video is not running.' }, 'video')).toEqual({ text: '', empty: 'Video is not running.' });
    expect(logText({ ...data, video: null, videoError: null }, 'video').empty).toBe('The video log can’t be read right now.');
    expect(logText({ ...data, video: [] }, 'video').empty).toBe('The video log is empty.');
    expect(logText({ ...data, relay: [] }, 'relay').empty).toBe('Nothing has been logged since Relay started.');
    const out = view({ data: { ...data, video: null, videoError: 'Video is switched off.' }, source: 'video' });
    expect(out).toContain('Video is switched off.');
    expect(out).not.toContain('<pre');
  });

  it('before the first answer, and when the read fails', () => {
    expect(view({ data: undefined, loading: true })).toContain('Reading the logs…');
    const failed = view({ data: undefined, error: 'Network error' });
    expect(failed).toContain('Couldn’t read the logs: Network error');
    expect(failed).not.toContain('Reading the logs…');
  });
});

describe('Settings › Health and logs is Relay Max\'s', () => {
  it('Relay Max lists it after Video and opens it; Relay Pro neither lists it nor opens it', () => {
    const max = settingsTabs(true).map((t) => t.id);
    expect(max.slice(max.indexOf('video'), max.indexOf('video') + 2)).toEqual(['video', 'health']);
    expect(settingsTabs(true).find((t) => t.id === 'health')?.label).toBe('Health and logs');
    expect(settingsTabs(false).map((t) => t.id)).not.toContain('health');
    expect(settingsTab('health', true)).toBe('health');
    expect(settingsTab('health', false)).toBe('general');
    expect(settingsTab('health')).toBe('general'); // a page without the edition tag is Relay Pro's
    expect(settingsTab('obs', false)).toBe('obs');
  });
});

describe('the frames-drawn warning on the landscape feed card', () => {
  const feed: FeedState = { feed: 'landscape', online: true, video: { codec: 'h264', width: 1280, height: 720, fps: 30 }, audio: { codec: 'aac', sampleRate: 48000, channels: 2 }, bitrateKbps: 6000 } as unknown as FeedState;

  it('only while video runs and reports, against the rate it is set to send or the rate Relay measures', () => {
    expect(drawnFrames(st({ health: { ...health, fps: 26.3, fpsTarget: 30 } }), null, NOW)).not.toBeNull();
    expect(drawnFrames(st({ health: { ...health, fps: 26.3 } }), 30, NOW)).not.toBeNull();
    expect(drawnFrames(st({ health: { ...health, fps: 30, fpsTarget: 30 } }), 30, NOW)).toBeNull();
    expect(drawnFrames(st({ state: 'restarting', health: { ...health, fps: 5, fpsTarget: 30 } }), 30, NOW)).toBeNull();
    expect(drawnFrames(st({ health: null }), 30, NOW)).toBeNull();
  });

  it('is on the card where the frame rate is read, with the full sentence behind it', () => {
    const drawn = drawnFrames(st({ health: { ...health, fps: 26.3, fpsTarget: 30 } }), null, NOW)!;
    const out = renderToStaticMarkup(<FeedCard feed="landscape" state={feed} loading={false} drawn={drawn} />);
    expect(out).toMatch(/<dt>Frame rate<\/dt><dd class="text-warn" title="OBS draws 26\.3 frames a second but sends 30:[^"]*" data-testid="feed-drawn-landscape">26\.3 fps drawn, 30 fps sent<\/dd>/);
    const plain = renderToStaticMarkup(<FeedCard feed="landscape" state={feed} loading={false} />);
    expect(plain).toContain('<dt>Frame rate</dt><dd>30 fps</dd>');
    expect(plain).not.toContain('feed-drawn');
  });
});
