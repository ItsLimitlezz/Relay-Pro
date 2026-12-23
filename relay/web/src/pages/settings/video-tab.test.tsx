// Settings › Video (Relay Max): the tab is Relay Max's and takes the place of OBS setup; the form's
// logic (what changed, what is refused before anything is sent, why a change can't be saved while a
// show is on or a recording runs); and the card as it is drawn, with the words a person reads.

import type { ServerObsStatus } from '@shared/server-obs';
import { readVideoSettings, VERTICAL_OFF_QUESTION, VERTICAL_OFF_UNKNOWN_QUESTION, VIDEO_SETTINGS_TOO_OLD, type VideoSettings } from '@shared/video-settings';
import { renderToStaticMarkup } from 'react-dom/server';
import { shellSettings } from '@shared/shell';
import { describe, expect, it } from 'vitest';
import { settingsTab, settingsTabs } from './settings-helpers';
import { digits, encoderName, fpsLabel, fpsOptions, lockedNote, stopNeeded, videoChange, videoForm, videoFormErrors, withCurrent, PRESET_OPTIONS, type VideoForm } from './video-form';
import { RECORDING_NEXT, RECORDING_QUALITY_ADVANCED, SOUND_AFTER_RESTART, VideoSettingsCard } from './VideoTab';

const SETTINGS: VideoSettings = readVideoSettings({
  video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080, fpsNum: 30, fpsDen: 1 },
  encoder: { mode: 'simple', id: 'x264', bitrateKbps: 6000, preset: 'veryfast', keyframeSec: 2 },
  audio: { sampleRate: 48000, channels: 2 },
  vertical: { enabled: true, warning: '', width: 1080, height: 1920 },
  recording: {
    format: 'mkv',
    quality: 'Stream',
    formats: [
      { value: 'mkv', label: 'Matroska (.mkv)' },
      { value: 'mp4', label: 'MP4 (.mp4)' },
    ],
    qualities: [
      { value: 'Stream', label: 'Same as stream' },
      { value: 'HQ', label: 'Indistinguishable quality, large file size' },
    ],
  },
  sending: { landscape: false, vertical: false, recording: false },
  resetNeeded: { video: 'stop', encoder: 'stop', audio: 'restart', recording: 'stop-recording', verticalSize: 'stop-vertical', verticalEnabled: 'none' },
})!;
const IDLE = { landscape: false, vertical: false, recording: false };
const LIVE = { landscape: true, vertical: true, recording: false };
const RECORDING = { landscape: false, vertical: false, recording: true };
/** An engine from before it had recording settings. */
const OLD: VideoSettings = { ...SETTINGS, recording: null };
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

  it('Relay Pro\'s Settings have a group for OBS, where Relay Max\'s have one for the picture', () => {
    expect(shellSettings('admin', true, 'pro').filter((s) => s.group === 'OBS').map((s) => s.id)).toEqual(['obs', 'transcoding']);
    expect(shellSettings('admin', true, 'max').filter((s) => s.group === 'Picture').map((s) => s.id)).toEqual(['video', 'transcoding', 'health']);
  });
});

describe('the form', () => {
  it('starts from the engine\'s settings, and nothing has changed', () => {
    const form = videoForm(SETTINGS);
    expect(form).toEqual({ baseWidth: '1920', baseHeight: '1080', outputWidth: '1920', outputHeight: '1080', fps: '30/1', bitrateKbps: '6000', preset: 'veryfast', sampleRate: '48000', channels: '2', recFormat: 'mkv', recQuality: 'Stream', verticalWidth: '1080', verticalHeight: '1920' });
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

  it('the recording: the engine\'s value is what is sent, only the one that changed; none where the engine has no such settings', () => {
    expect(videoChange({ ...videoForm(SETTINGS), recFormat: 'mp4' }, SETTINGS)).toEqual({ change: { recording: { format: 'mp4' } }, groups: ['recording'] });
    expect(videoChange({ ...videoForm(SETTINGS), recFormat: 'mp4', recQuality: 'HQ' }, SETTINGS).change).toEqual({ recording: { format: 'mp4', quality: 'HQ' } });
    expect(videoForm(OLD)).toMatchObject({ recFormat: '', recQuality: '' });
    expect(videoChange({ ...videoForm(OLD), recFormat: 'mp4' }, OLD)).toEqual({ change: {}, groups: [] });
    // Advanced output: no quality in the form, and none is sent.
    const adv: VideoSettings = { ...SETTINGS, recording: { ...SETTINGS.recording!, quality: null, qualities: [] } };
    expect(videoForm(adv).recQuality).toBe('');
    expect(videoChange({ ...videoForm(adv), recFormat: 'mp4' }, adv).change).toEqual({ recording: { format: 'mp4' } });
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
    expect(stopNeeded(['encoder'], SETTINGS, { ...IDLE, landscape: true })).toEqual(['Stop the show to change the encoder or bitrate.']);
    // The vertical's size needs only the vertical stopped; the switch needs nothing stopped.
    expect(stopNeeded(['verticalSize'], SETTINGS, { ...IDLE, landscape: true })).toEqual([]);
    expect(stopNeeded(['verticalSize'], SETTINGS, { ...IDLE, vertical: true })).toEqual(['Stop the vertical to change its size.']);
    expect(stopNeeded(['verticalEnabled'], SETTINGS, LIVE)).toEqual([]);
    expect(lockedNote(SETTINGS, IDLE)).toBeNull();
    expect(lockedNote(SETTINGS, LIVE)).toBe('The landscape and the vertical are being sent. The picture, the encoder and the sound can be changed once the show is stopped; nothing here stops it.');
    expect(lockedNote(SETTINGS, { ...IDLE, landscape: true })).toMatch(/^The landscape is being sent\./);
    expect(lockedNote(SETTINGS, { ...IDLE, vertical: true })).toMatch(/^The vertical is being sent\./);
  });

  it('while a recording runs: its format and quality, the picture and the encoder wait for it, in words; the sound does not', () => {
    expect(stopNeeded(['recording'], SETTINGS, RECORDING)).toEqual(['Stop the recording to change its format or quality.']);
    expect(stopNeeded(['video'], SETTINGS, RECORDING)).toEqual(['Stop the recording to change the picture size or frame rate.']);
    expect(stopNeeded(['encoder'], SETTINGS, RECORDING)).toEqual(['Stop the recording to change the encoder or bitrate.']);
    expect(stopNeeded(['audio', 'verticalSize'], SETTINGS, RECORDING)).toEqual([]);
    // A show does not hold the recording's settings; under a show and a recording the show is named for the picture.
    expect(stopNeeded(['recording'], SETTINGS, LIVE)).toEqual([]);
    expect(stopNeeded(['video', 'recording'], SETTINGS, { ...LIVE, recording: true })).toEqual(['Stop the show to change the picture size or frame rate.', 'Stop the recording to change its format or quality.']);
    expect(lockedNote(SETTINGS, RECORDING)).toBe('A recording is running. The picture, the encoder and the recording’s format and quality can be changed once it is stopped; nothing here stops it.');
    expect(lockedNote(OLD, RECORDING)).toBe('A recording is running. The picture and the encoder can be changed once it is stopped; nothing here stops it.');
    expect(lockedNote(SETTINGS, { ...LIVE, recording: true })).toBe(
      'The landscape and the vertical are being sent. The picture, the encoder and the sound can be changed once the show is stopped; nothing here stops it. A recording is running too: its format and quality can be changed once it is stopped.',
    );
  });
});

describe('the card', () => {
  it('idle: every group with the engine\'s values, Save waits for a change', () => {
    const out = card();
    for (const text of ['Picture, encoder, sound and recording', 'Recording format', 'Recording quality', 'A change applies to the next recording.', 'Canvas width', 'Canvas height', 'Output width', 'Output height', 'Frame rate', 'Encoder', 'x264 (software, H.264)', 'Keyframes', 'Every 2 s', 'Bitrate (kbps)', 'Preset', 'Sound', 'Sample rate', 'Channels', 'A change to the sound applies after Restart video.', 'Vertical canvas', 'Vertical width', 'Vertical height']) {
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
    // The recording's choices are the engine's, by its names, with the one in use selected.
    expect(out).toMatch(/<option value="mkv" selected="">Matroska \(\.mkv\)<\/option>/);
    expect(out).toContain('<option value="mp4">MP4 (.mp4)</option>');
    expect(out).toMatch(/<option value="Stream" selected="">Same as stream<\/option>/);
    // No on/off switch for video itself.
    expect(out).not.toContain('Run video');
    expect(out).toContain('What OBS draws and sends. Saved in OBS itself.');
  });

  it('an engine from before it had recording settings: no recording group', () => {
    const out = card({ settings: OLD });
    expect(out).not.toContain('Recording format');
    expect(out).not.toContain('data-testid="video-recording-note"');
    expect(out).toContain('Canvas width');
  });

  it('a recording runs: said above the form; its format, the picture and the bitrate can\'t be saved, the sound can', () => {
    const rec = status(undefined, { record: { active: true, paused: false, timecode: '00:01:00.000' } });
    const untouched = card({ status: rec });
    expect(untouched).toContain('data-testid="video-locked"');
    expect(untouched).toContain('A recording is running.');
    const format = card({ status: rec, form: { recFormat: 'mp4' } });
    expect(format).toContain('Stop the recording to change its format or quality.');
    expect(format).toContain('Nothing is saved until then, and nothing here stops the show or the recording.');
    expect(format).toMatch(/<button type="submit"[^>]*disabled=""/);
    expect(card({ status: rec, form: { fps: '60/1' } })).toContain('Stop the recording to change the picture size or frame rate.');
    expect(card({ status: rec, form: { bitrateKbps: '3000' } })).toContain('Stop the recording to change the encoder or bitrate.');
    const sound = card({ status: rec, form: { channels: '1' } });
    expect(sound).not.toContain('data-testid="video-stop-needed"');
    expect(sound).not.toMatch(/<button type="submit"[^>]*disabled=""/);
    // Not recording, as the status says it now: the same change can be saved, whatever the settings said when read.
    const stale = readVideoSettings({ ...SETTINGS, sending: { ...IDLE, recording: true } })!;
    const idle = card({ settings: stale, status: status(undefined, { record: { active: false, paused: false, timecode: '00:00:00.000' } }), form: { recFormat: 'mp4' } });
    expect(idle).not.toContain('data-testid="video-stop-needed"');
    // A status without the recording's state (an older engine's health): the settings' own answer counts.
    expect(card({ settings: stale, status: status(), form: { recFormat: 'mp4' } })).toContain('data-testid="video-stop-needed"');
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
    expect(changed).toContain('Nothing is saved until then, and nothing here stops the show or the recording.');
    expect(changed).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>(<[^>]+>)*Save/);
    // The same change with nothing being sent can be saved.
    const idle = card({ form: { fps: '60/1', bitrateKbps: '3000' } });
    expect(idle).not.toContain('data-testid="video-stop-needed"');
    expect(idle).not.toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it('what is being sent is what the status says now, not what it was when the settings were read', () => {
    const stale = readVideoSettings({ ...SETTINGS, sending: LIVE })!;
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
    // The recording's format is still there to change; its quality is set up elsewhere, and that is said.
    const rec = card({ settings: { ...adv, recording: { ...SETTINGS.recording!, quality: null, qualities: [] } } });
    expect(rec).toContain('Recording format');
    expect(rec).not.toContain('Recording quality');
    expect(rec).toContain(`${RECORDING_NEXT} ${RECORDING_QUALITY_ADVANCED}`);
    expect(RECORDING_QUALITY_ADVANCED).toBe('The recording’s quality is set up in Advanced output mode, so it can’t be changed here.');
  });

  it('without a graphics card: the engine\'s own warning at the vertical switch; else what Relay knows of it', () => {
    const warned = readVideoSettings({ ...SETTINGS, vertical: { ...SETTINGS.vertical, warning: 'The engine says: no graphics card.' } })!;
    expect(card({ settings: warned })).toContain('The engine says: no graphics card.');
    const off = readVideoSettings({ ...SETTINGS, vertical: { ...SETTINGS.vertical, enabled: false } })!;
    const software = card({ settings: off, status: status(undefined, { renderer: 'software', verticalCanvas: false }) });
    expect(software).toContain('data-testid="video-vertical-note"');
    expect(software).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(software).toContain('Off: OBS draws the landscape picture only.');
    expect(card()).not.toContain('data-testid="video-vertical-note"');
  });

  it('no vertical canvas in this engine: no vertical group', () => {
    const out = card({ settings: { ...SETTINGS, vertical: null } });
    expect(out).not.toContain('Vertical canvas');
    expect(out).not.toContain('role="switch"');
  });

  it('video not running, the read failed, or not read yet: says which, and claims nothing', () => {
    const stopped = card({ settings: null, status: { ...status(), state: 'stopped', health: null } as ServerObsStatus });
    expect(stopped).toContain('These settings can be seen and changed while video runs. Video is not running.');
    expect(card({ settings: null, status: { ...status(), state: 'starting', health: null } as ServerObsStatus })).toContain('Video is starting.');
    const failed = card({ settings: null, error: 'Video answered with something Relay can\'t read.' });
    expect(failed).toContain('Couldn’t read the video settings: Video answered with something Relay can');
    expect(failed).toContain('Try again');
    // An engine from before these settings (the image with an older video): a fact with what comes next, no Try again.
    const old = card({ settings: null, error: VIDEO_SETTINGS_TOO_OLD });
    expect(old).toContain('data-testid="video-settings-too-old"');
    expect(old).toContain('This version of video has no settings to read here. They can be changed here once video is updated.');
    expect(old).not.toContain('Couldn’t read');
    expect(old).not.toContain('Try again');
    expect(old).not.toContain('<form');
    expect(card({ settings: null })).toContain('Reading the video settings…');
    for (const out of [stopped, failed]) expect(out).not.toContain('<form');
  });

  it('the words asked before the vertical is turned off under a show, and said after the sound is saved', () => {
    expect(VERTICAL_OFF_QUESTION).toBe('The vertical is being sent. Turning the vertical canvas off ends the vertical picture of the show. Turn it off?');
    expect(VERTICAL_OFF_UNKNOWN_QUESTION).toBe('Relay couldn’t check whether the vertical is being sent right now. If it is, turning the vertical canvas off ends the vertical picture of the show. Turn it off?');
    expect(SOUND_AFTER_RESTART).toBe('The sound change is saved. It applies after Restart video.');
  });
});
