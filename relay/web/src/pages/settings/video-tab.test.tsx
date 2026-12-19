// Settings › Video (Relay Max): the tab is Relay Max's and takes the place of OBS setup; the form's
// logic (what changed, what is refused before anything is sent, why a change can't be saved while a
// show is on); and the card as it is drawn, with the words a person reads.

import type { ServerObsStatus } from '@shared/server-obs';
import { readVideoSettings, type VideoSettings } from '@shared/video-settings';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SETTINGS_INTRO } from '../SettingsPage';
import { settingsTab, settingsTabs } from './settings-helpers';
import { digits, encoderName, fpsLabel, fpsOptions, lockedNote, stopNeeded, videoChange, videoForm, videoFormErrors, withCurrent, PRESET_OPTIONS, type VideoForm } from './video-form';
import { SOUND_AFTER_RESTART, VERTICAL_OFF_QUESTION, VideoSettingsCard } from './VideoTab';

const SETTINGS: VideoSettings = readVideoSettings({
  video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNum: 30, fpsDen: 1 },
  encoder: { mode: 'simple', id: 'x264', bitrateKbps: 6000, preset: 'veryfast', keyframeSec: 2 },
  audio: { sampleRate: 48000, channels: 2 },
  vertical: { enabled: true, warning: '', width: 1080, height: 1920 },
  sending: { landscape: false, vertical: false },
  resetNeeded: { video: 'stop', encoder: 'stop', audio: 'restart', verticalSize: 'stop-vertical', verticalEnabled: 'none' },
})!;
const IDLE = { landscape: false, vertical: false };
const LIVE = { landscape: true, vertical: true };
const noop = () => {};
const save = () => Promise.reject(new Error('not in a static render'));

const health = (outputs: { landscape: string; vertical: string }, more: Record<string, unknown> = {}) => ({ ok: true, obs: 'running', outputs, fps: 30, cpu: 10, skippedFrames: 0, at: '2026-12-18T00:00:00.000Z', ...more });
const status = (outputs = { landscape: 'off', vertical: 'off' }, more: Record<string, unknown> = {}): ServerObsStatus =>
  ({ enabled: true, forced: true, setting: false, state: 'running', pid: 1, restarts: 0, crashes: 0, lastExit: null, problem: null, since: '2026-12-18T00:00:00.000Z', webPort: 4860, wsPort: 4455, profileId: 'default', health: health(outputs, more) }) as unknown as ServerObsStatus;

const card = (opts: { settings?: VideoSettings | null; status?: ServerObsStatus | null; error?: string | null; form?: Partial<VideoForm> } = {}) =>
  renderToStaticMarkup(
    <VideoSettingsCard status={opts.status === undefined ? status() : opts.status} settings={opts.settings === undefined ? SETTINGS : opts.settings} error={opts.error ?? null} loading={false} onRetry={noop} onSave={save} onStale={noop} initialForm={opts.form} />,
  );

describe('Settings › Video is Relay Max\'s, where Relay Pro has OBS setup', () => {
  it('Relay Max: Video in the place of OBS setup; Relay Pro: OBS setup and no Video', () => {
    const max = settingsTabs(true).map((t) => t.id);
    const pro = settingsTabs(false).map((t) => t.id);
    expect(max).toContain('video');
    expect(max).not.toContain('obs');
    expect(pro).toContain('obs');
    expect(pro).not.toContain('video');
    expect(max.indexOf('video')).toBe(pro.indexOf('obs'));
    expect(settingsTabs(true).find((t) => t.id === 'video')?.label).toBe('Video');
    // An address of the other product's tab opens General, never a blank page.
    expect(settingsTab('video', true)).toBe('video');
    expect(settingsTab('video', false)).toBe('general');
    expect(settingsTab('obs', true)).toBe('general');
    expect(settingsTab('obs', false)).toBe('obs');
  });

  it('the line under Settings does not send a Relay Max admin looking for OBS', () => {
    expect(SETTINGS_INTRO.max).not.toMatch(/OBS/);
    expect(SETTINGS_INTRO.pro).toContain('OBS setup');
  });
});

describe('the form', () => {
  it('starts from the engine\'s settings, and nothing has changed', () => {
    const form = videoForm(SETTINGS);
    expect(form).toEqual({ baseWidth: '1920', baseHeight: '1080', outputWidth: '1920', outputHeight: '1080', fps: '30/1', bitrateKbps: '6000', preset: 'veryfast', sampleRate: '48000', channels: '2', verticalWidth: '1080', verticalHeight: '1920' });
    expect(videoChange(form, SETTINGS)).toEqual({ change: {}, groups: [] });
    expect(videoFormErrors(form, SETTINGS)).toEqual({});
  });

  it('sends only what changed: a size as its two numbers, a frame rate as its two', () => {
    const form = { ...videoForm(SETTINGS), outputWidth: '1280', outputHeight: '720', fps: '30000/1001', bitrateKbps: '4500', channels: '1', verticalHeight: '1280' };
    expect(videoChange(form, SETTINGS)).toEqual({
      change: { video: { outputWidth: 1280, outputHeight: 720, fpsNum: 30000, fpsDen: 1001 }, encoder: { bitrateKbps: 4500 }, audio: { channels: 1 }, vertical: { width: 1080, height: 1280 } },
      groups: ['video', 'encoder', 'audio', 'verticalSize'],
    });
    // One number of a pair changed: the pair goes, as the engine wants it.
    expect(videoChange({ ...videoForm(SETTINGS), baseWidth: '1280' }, SETTINGS).change).toEqual({ video: { baseWidth: 1280, baseHeight: 1080 } });
    // Without a vertical canvas there is no vertical size to send.
    expect(videoChange({ ...videoForm(SETTINGS), verticalWidth: '720' }, { ...SETTINGS, vertical: null }).groups).toEqual([]);
  });

  it('refuses a value the engine would refuse, before anything is sent; an untouched field is never wrong', () => {
    const form = { ...videoForm(SETTINGS), baseWidth: '32', outputHeight: '', bitrateKbps: '100', verticalWidth: '9000' };
    expect(videoFormErrors(form, SETTINGS)).toEqual({
      baseWidth: 'A whole number from 64 to 8192.',
      outputHeight: 'A whole number from 64 to 8192.',
      bitrateKbps: 'A whole number from 300 to 50000 kbps.',
      verticalWidth: 'A whole number from 64 to 8192.',
    });
    const odd = readVideoSettings({ ...SETTINGS, encoder: { ...SETTINGS.encoder, bitrateKbps: 100 } })!;
    expect(videoFormErrors(videoForm(odd), odd)).toEqual({});
    expect(digits('19x20 px')).toBe('1920');
    expect(digits('1234567')).toBe('12345');
  });

  it('frame rates by the names people know, and the engine\'s own rate is never dropped from the list', () => {
    expect(fpsLabel(30, 1)).toBe('30 fps');
    expect(fpsLabel(30000, 1001)).toBe('29.97 fps');
    expect(fpsLabel(48, 1)).toBe('48 fps');
    expect(fpsLabel(120000, 1001)).toBe('119.88 fps');
    expect(fpsOptions({ fpsNum: 30, fpsDen: 1 }).map((o) => o.label)).toEqual(['23.976 fps', '24 fps', '25 fps', '29.97 fps', '30 fps', '50 fps', '59.94 fps', '60 fps']);
    expect(fpsOptions({ fpsNum: 48, fpsDen: 1 })[0]).toEqual({ value: '48/1', label: '48 fps' });
    expect(withCurrent(PRESET_OPTIONS, 'placebo')[0]).toEqual({ value: 'placebo', label: 'placebo' });
    expect(withCurrent(PRESET_OPTIONS, 'fast')).toHaveLength(PRESET_OPTIONS.length);
    expect(encoderName('x264')).toBe('x264 (software, H.264)');
    expect(encoderName('h264_vaapi')).toBe('h264_vaapi');
    expect(encoderName(null)).toBe('Unknown');
  });

  it('while a show is on: which change needs it stopped, in words, one sentence a group', () => {
    expect(stopNeeded(['video', 'encoder', 'audio', 'verticalSize'], SETTINGS, IDLE)).toEqual([]);
    expect(stopNeeded(['video', 'audio'], SETTINGS, LIVE)).toEqual(['Stop the show to change the picture size or frame rate.', 'Stop the show to change the audio. It applies after Restart video.']);
    expect(stopNeeded(['encoder'], SETTINGS, { landscape: true, vertical: false })).toEqual(['Stop the show to change the encoder or bitrate.']);
    // The vertical's size needs only the vertical stopped; the switch needs nothing stopped.
    expect(stopNeeded(['verticalSize'], SETTINGS, { landscape: true, vertical: false })).toEqual([]);
    expect(stopNeeded(['verticalSize'], SETTINGS, { landscape: false, vertical: true })).toEqual(['Stop the vertical to change its size.']);
    expect(stopNeeded(['verticalEnabled'], SETTINGS, LIVE)).toEqual([]);
    expect(lockedNote(SETTINGS, IDLE)).toBeNull();
    expect(lockedNote(SETTINGS, LIVE)).toBe('The landscape and the vertical are being sent. The picture, the encoder and the sound can be changed once the show is stopped; nothing here stops it.');
    expect(lockedNote(SETTINGS, { landscape: true, vertical: false })).toMatch(/^The landscape is being sent\./);
    expect(lockedNote(SETTINGS, { landscape: false, vertical: true })).toMatch(/^The vertical is being sent\./);
  });
});

describe('the card', () => {
  it('idle: every group with the engine\'s values, Save waits for a change', () => {
    const out = card();
    for (const text of ['Picture, encoder and sound', 'Canvas width', 'Canvas height', 'Output width', 'Output height', 'Frame rate', 'Encoder', 'x264 (software, H.264)', 'Keyframes', 'Every 2 s', 'Bitrate (kbps)', 'Preset', 'Sound', 'Sample rate', 'Channels', 'A change to the sound applies after Restart video.', 'Vertical canvas', 'Vertical width', 'Vertical height']) {
      expect(out, text).toContain(text);
    }
    expect(out).toContain('value="1920"');
    expect(out).toContain('value="6000"');
    expect(out).toMatch(/<option value="30\/1" selected="">30 fps<\/option>/);
    expect(out).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(out).toContain('The switch applies at once.');
    expect(out).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>(<[^>]+>)*Save/);
    expect(out).not.toContain('data-testid="video-stop-needed"');
    expect(out).not.toContain('data-testid="video-locked"');
    // No recording group: the engine has no call for it yet. No on/off switch for video itself.
    expect(out).not.toMatch(/Recording/);
    expect(out).not.toContain('Run video');
  });

  it('a show is on: said above the form; a change that needs it stopped is named in words and can\'t be saved', () => {
    const live = status({ landscape: 'live', vertical: 'live' });
    const untouched = card({ status: live });
    expect(untouched).toContain('data-testid="video-locked"');
    expect(untouched).toContain('nothing here stops it');
    expect(untouched).not.toContain('data-testid="video-stop-needed"');
    const changed = card({ status: live, form: { fps: '60/1', bitrateKbps: '3000' } });
    expect(changed).toContain('data-testid="video-stop-needed"');
    expect(changed).toContain('Stop the show to change the picture size or frame rate.');
    expect(changed).toContain('Stop the show to change the encoder or bitrate.');
    expect(changed).toContain('Nothing is saved until then, and nothing here stops the show.');
    expect(changed).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>(<[^>]+>)*Save/);
    // The same change with nothing being sent can be saved.
    const idle = card({ form: { fps: '60/1', bitrateKbps: '3000' } });
    expect(idle).not.toContain('data-testid="video-stop-needed"');
    expect(idle).not.toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it('what is being sent is what the status says now, not what it was when the settings were read', () => {
    const stale = readVideoSettings({ ...SETTINGS, sending: { landscape: true, vertical: true } })!;
    expect(card({ settings: stale, status: status() })).not.toContain('data-testid="video-locked"');
    // No status to go by: the settings' own answer counts.
    expect(card({ settings: stale, status: null })).toContain('data-testid="video-locked"');
  });

  it('a wrong value says what is allowed, at its field, and Save waits', () => {
    const out = card({ form: { baseWidth: '32' } });
    expect(out).toContain('A whole number from 64 to 8192.');
    expect(out).toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it('Advanced output: the encoder is said, and its bitrate and preset are not offered', () => {
    const adv = readVideoSettings({ ...SETTINGS, encoder: { mode: 'advanced', id: 'h264_vaapi', bitrateKbps: null, preset: null, keyframeSec: null } })!;
    const out = card({ settings: adv });
    expect(out).toContain('h264_vaapi');
    expect(out).toContain('The encoder is set up in Advanced output mode, so its bitrate and preset can’t be changed here.');
    expect(out).not.toContain('Bitrate (kbps)');
    expect(out).not.toContain('Keyframes');
  });

  it('without a graphics card: the engine\'s own warning at the vertical switch; else what Relay knows of it', () => {
    const warned = readVideoSettings({ ...SETTINGS, vertical: { ...SETTINGS.vertical, warning: 'The engine says: no graphics card.' } })!;
    expect(card({ settings: warned })).toContain('The engine says: no graphics card.');
    const off = readVideoSettings({ ...SETTINGS, vertical: { ...SETTINGS.vertical, enabled: false } })!;
    const software = card({ settings: off, status: status(undefined, { renderer: 'software', verticalCanvas: false }) });
    expect(software).toContain('data-testid="video-vertical-note"');
    expect(software).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(software).toContain('Off: the Switcher draws the landscape picture only.');
    expect(card()).not.toContain('data-testid="video-vertical-note"');
  });

  it('no vertical canvas in this engine: no vertical group', () => {
    const out = card({ settings: { ...SETTINGS, vertical: null } });
    expect(out).not.toContain('Vertical canvas');
    expect(out).not.toContain('role="switch"');
  });

  it('video not running, the read failed, or not read yet: says which, and claims nothing', () => {
    const stopped = card({ settings: null, status: { ...status(), state: 'stopped', health: null } as ServerObsStatus });
    expect(stopped).toContain('These settings are read from video while it runs. Video is not running.');
    expect(card({ settings: null, status: { ...status(), state: 'starting', health: null } as ServerObsStatus })).toContain('Video is starting.');
    const failed = card({ settings: null, error: 'This version of video has no settings to read here.' });
    expect(failed).toContain('Couldn’t read the video settings: This version of video has no settings to read here.');
    expect(failed).toContain('Try again');
    expect(card({ settings: null })).toContain('Reading the video settings…');
    for (const out of [stopped, failed]) expect(out).not.toContain('<form');
  });

  it('the words asked before the vertical is turned off under a show, and said after the sound is saved', () => {
    expect(VERTICAL_OFF_QUESTION).toBe('The vertical is being sent. Turning the vertical canvas off ends the vertical picture of the show. Turn it off?');
    expect(SOUND_AFTER_RESTART).toBe('The sound change is saved. It applies after Restart video.');
  });
});
