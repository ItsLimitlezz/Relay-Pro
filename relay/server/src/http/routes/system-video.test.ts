// GET/PUT /api/system/video (Relay Max, Settings › Video): Relay as main() builds it, with the real
// stand-in CTD OBS (relay/tools/ctd-obs-stub) as its supervised child, which follows the engine's
// rules for /api/video. What is proved here:
// - video is on without anyone switching it on (Relay Max runs it always);
// - admins only; the settings come back as the engine has them, and only what the contract lists;
// - a change that needs the show stopped is refused with the engine's words, nothing changes, and
//   nothing is stopped; the vertical switch needs no stop.
// Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import type { RecordResponse } from '../../../../shared/server-obs.js';
import type { Role } from '../../../../shared/types.js';
import { readSendingVertical, readVideoSettings, VIDEO_STOP_RECORDING_WORDS, VIDEO_STOP_WORDS, videoGroupBlocked, videoGroupStopWords, type VideoSettings, type VideoSettingsSaved } from '../../../../shared/video-settings.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { alwaysOnEnv } from '../../studio/obs-config.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));

describe('Relay Max runs video always', () => {
  it('an environment that does not say is read as on; one that says off is left alone', () => {
    expect(alwaysOnEnv({}).RELAY_PRO_OBS).toBe('1');
    expect(alwaysOnEnv({ RELAY_PRO_OBS: '  ' }).RELAY_PRO_OBS).toBe('1');
    expect(alwaysOnEnv({ RELAY_PRO_OBS: '1' }).RELAY_PRO_OBS).toBe('1');
    for (const off of ['0', 'off', 'false', 'no']) expect(alwaysOnEnv({ RELAY_PRO_OBS: off }).RELAY_PRO_OBS).toBe(off);
    // Nothing else of the environment is touched, and the one given is not written to.
    const env = { PATH: '/bin' };
    expect(alwaysOnEnv(env)).toEqual({ PATH: '/bin', RELAY_PRO_OBS: '1' });
    expect(env).toEqual({ PATH: '/bin' });
  });
});

describe('the engine\'s settings, as Relay reads them', () => {
  const answer = {
    video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNum: 30000, fpsDen: 1001 },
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
    sending: { landscape: true, vertical: false, recording: false },
    resetNeeded: { video: 'stop', encoder: 'stop', audio: 'restart', recording: 'stop-recording', verticalSize: 'stop-vertical', verticalEnabled: 'none' },
  };

  it('only what the contract lists gets through', () => {
    const read = readVideoSettings({ ...answer, secret: 'x', video: { ...answer.video, path: '/data/obs' }, encoder: { ...answer.encoder, key: 'live_abc' }, recording: { ...answer.recording, path: '/data/recordings' } });
    expect(read).toEqual(answer);
  });

  it('the recording: the engine\'s own choices with their names; a choice that is not a value and a name is left out', () => {
    const read = readVideoSettings({ ...answer, recording: { format: 'mp4', quality: 'HQ', formats: [{ value: 'mp4', label: 'MP4 (.mp4)' }, { value: 'mov' }, 'mkv', { label: 'No value' }, null], qualities: [{ value: 'HQ', label: 7 }] } })!;
    expect(read.recording).toEqual({ format: 'mp4', quality: 'HQ', formats: [{ value: 'mp4', label: 'MP4 (.mp4)' }, { value: 'mov', label: 'mov' }], qualities: [{ value: 'HQ', label: 'HQ' }] });
    // Advanced output: no quality to choose, whatever list came with it.
    expect(readVideoSettings({ ...answer, recording: { ...answer.recording, quality: null } })!.recording).toMatchObject({ quality: null, qualities: [] });
    // An engine from before it had recording settings: none, and nothing is said to be recording.
    const { recording: _none, ...old } = answer;
    const before = readVideoSettings({ ...old, sending: { landscape: false, vertical: false } })!;
    expect(before.recording).toBeNull();
    expect(before.sending.recording).toBe(false);
    expect(readVideoSettings({ ...answer, recording: { quality: 'HQ' } })!.recording).toBeNull();
  });

  it('whether the vertical is being sent, only where the answer says so', () => {
    expect(readSendingVertical({ sending: { vertical: true } })).toBe(true);
    expect(readSendingVertical({ sending: { vertical: false } })).toBe(false);
    for (const raw of [null, {}, { sending: null }, { sending: {} }, { sending: { vertical: 'live' } }, { sending: { landscape: true } }, 'x']) expect(readSendingVertical(raw), JSON.stringify(raw)).toBeNull();
  });

  it('an answer without a usable picture size is not one; missing parts get careful defaults', () => {
    expect(readVideoSettings(null)).toBeNull();
    expect(readVideoSettings({ video: { ...answer.video, baseWidth: '1920' } })).toBeNull();
    const bare = readVideoSettings({ video: answer.video })!;
    expect(bare.vertical).toBeNull();
    expect(bare.recording).toBeNull();
    expect(bare.sending).toEqual({ landscape: false, vertical: false, recording: false });
    expect(bare.encoder).toEqual({ mode: 'simple', id: null, bitrateKbps: null, preset: null, keyframeSec: null });
    // What a group needs, when the engine doesn't say: warned about, never waved through.
    expect(bare.resetNeeded).toEqual(answer.resetNeeded);
    expect(readVideoSettings({ ...answer, resetNeeded: { video: 'whatever' } })!.resetNeeded.video).toBe('stop');
  });

  it('what is blocked while something is sent, and the words for it', () => {
    const s = readVideoSettings(answer)!;
    const idle = { landscape: false, vertical: false, recording: false };
    const landscape = { landscape: true, vertical: false, recording: false };
    const vertical = { landscape: false, vertical: true, recording: false };
    const recording = { landscape: false, vertical: false, recording: true };
    for (const g of ['video', 'encoder', 'audio', 'recording', 'verticalSize', 'verticalEnabled'] as const) expect(videoGroupBlocked(g, s, idle)).toBe(false);
    for (const g of ['video', 'encoder', 'audio'] as const) {
      expect(videoGroupBlocked(g, s, landscape)).toBe(true);
      expect(videoGroupBlocked(g, s, vertical)).toBe(true);
    }
    expect(videoGroupBlocked('verticalSize', s, landscape)).toBe(false);
    expect(videoGroupBlocked('verticalSize', s, vertical)).toBe(true);
    expect(videoGroupBlocked('verticalEnabled', s, { landscape: true, vertical: true, recording: true })).toBe(false);
    expect(VIDEO_STOP_WORDS.video).toBe('Stop the show to change the picture size or frame rate.');
    // A recording: its own format and quality wait for it, and so do the picture and the encoder (a
    // recording can share the stream's). The sound and the vertical's size do not.
    expect(videoGroupStopWords('recording', s, recording)).toBe('Stop the recording to change its format or quality.');
    expect(videoGroupStopWords('video', s, recording)).toBe('Stop the recording to change the picture size or frame rate.');
    expect(videoGroupStopWords('encoder', s, recording)).toBe('Stop the recording to change the encoder or bitrate.');
    expect(VIDEO_STOP_RECORDING_WORDS).toEqual({ video: 'Stop the recording to change the picture size or frame rate.', encoder: 'Stop the recording to change the encoder or bitrate.' });
    for (const g of ['audio', 'verticalSize'] as const) expect(videoGroupBlocked(g, s, recording)).toBe(false);
    // A show does not hold the recording's settings (the next recording uses them); with both, the show is named for the picture.
    expect(videoGroupBlocked('recording', s, landscape)).toBe(false);
    for (const g of ['video', 'encoder'] as const) expect(videoGroupStopWords(g, s, { landscape: true, vertical: false, recording: true })).toBe(VIDEO_STOP_WORDS[g]);
  });
});

describe.skipIf(process.platform === 'win32')('GET and PUT /api/system/video', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let stubPort: number;
  let n = 0;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-video-'));
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('STUDIO', 'off');
    // Not said: Relay Max runs video without anyone switching it on.
    vi.stubEnv('RELAY_PRO_OBS', '');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    app = await buildApp(services, null);
    await app.ready();
    obs = obsOf(services)!;
    obs.start();
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run and answer');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await obs?.stop();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  }
  const get = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/system/video', headers });
  const put = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'PUT', url: '/api/system/video', headers, payload: payload as object });
  const stub = (p: string, body: unknown) => fetch(`http://127.0.0.1:${stubPort}/__stub/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const settings = async (): Promise<VideoSettings> => (await get(login('admin'))).json<VideoSettings>();

  it('video is on with nothing switched on: no saved switch, and the status says it is not one', () => {
    const status = obs.status();
    expect(status).toMatchObject({ enabled: true, forced: true, setting: false, state: 'running' });
  });

  it('admins only, never cached; the settings as the engine has them', async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get(login('operator'))).statusCode).toBe(403);
    const res = await get(login('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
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
          { value: 'mov', label: 'QuickTime (.mov)' },
          { value: 'hybrid_mp4', label: 'Hybrid MP4 (.mp4)' },
          { value: 'fragmented_mp4', label: 'Fragmented MP4 (.mp4)' },
          { value: 'mpegts', label: 'MPEG-TS (.ts)' },
        ],
        qualities: [
          { value: 'Stream', label: 'Same as stream' },
          { value: 'Small', label: 'High quality, medium file size' },
          { value: 'HQ', label: 'Indistinguishable quality, large file size' },
        ],
      },
      sending: { landscape: false, vertical: false, recording: false },
      resetNeeded: { video: 'stop', encoder: 'stop', audio: 'restart', recording: 'stop-recording', verticalSize: 'stop-vertical', verticalEnabled: 'none' },
    });
  });

  it('a change is saved in the engine, comes back, and is in the audit log; the sound says it waits for a restart', async () => {
    const admin = login('admin');
    const res = await put(admin, { encoder: { bitrateKbps: 4500, preset: 'faster' }, video: { outputWidth: 1280, outputHeight: 720 } });
    expect(res.statusCode).toBe(200);
    const saved = res.json<VideoSettingsSaved>();
    expect(saved.groups).toEqual(['video', 'encoder']);
    expect(saved.restartNeeded).toBe(false);
    expect(saved.settings?.encoder).toMatchObject({ bitrateKbps: 4500, preset: 'faster' });
    expect((await settings()).video).toMatchObject({ outputWidth: 1280, outputHeight: 720, baseWidth: 1920 });
    const entry = services.repos.audit.list({ limit: 5 }).find((e) => e.action === 'obs.video');
    expect(entry?.detail).toContain('video, encoder');
    expect(entry?.detail).toContain('"bitrateKbps":4500');
    const sound = (await put(admin, { audio: { channels: 1 } })).json<VideoSettingsSaved>();
    expect(sound).toMatchObject({ groups: ['audio'], restartNeeded: true });
    expect(sound.settings?.audio).toEqual({ sampleRate: 48000, channels: 1 });
  });

  it('what Relay does not know is refused before the engine is asked; what the engine will not take comes back in its words', async () => {
    const admin = login('admin');
    const before = await settings();
    for (const body of [{ record: { format: 'mkv' } }, { recording: { format: 'mkv', path: '/x' } }, { recording: { format: '' } }, { video: { baseWidth: 1920, path: '/x' } }, { encoder: { id: 'nvenc' } }, { video: { baseWidth: 10 } }, {}, { video: {} }]) {
      const res = await put(admin, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json<{ code: string }>().code).toBe('invalid');
    }
    // A width without its height, a sample rate it has not: the engine's own sentences.
    const lone = await put(admin, { video: { baseWidth: 1280 } });
    expect(lone.statusCode).toBe(400);
    expect(lone.json()).toMatchObject({ error: 'baseWidth and baseHeight go together, 64 to 8192', code: 'invalid', group: 'video' });
    const rate = await put(admin, { audio: { sampleRate: 32000 } });
    expect(rate.json()).toMatchObject({ error: 'sampleRate is 44100 or 48000', code: 'invalid', group: 'audio' });
    expect(await settings()).toEqual(before);
    expect((await put(login('operator'), { encoder: { bitrateKbps: 3000 } })).statusCode).toBe(403);
    expect((await put({}, { encoder: { bitrateKbps: 3000 } })).statusCode).toBe(401);
    expect((await settings()).encoder.bitrateKbps).toBe(before.encoder.bitrateKbps);
  });

  it('while a show is being sent: refused with the reason in words, nothing changes, nothing is stopped', async () => {
    const admin = login('admin');
    await stub('health', { outputs: { landscape: 'live', vertical: 'live' } });
    await waitFor(() => obs.status().health?.outputs.landscape === 'live', 15_000, 'the outputs to report sending');
    const before = await settings();
    expect(before.sending).toEqual({ landscape: true, vertical: true, recording: false });
    const fps = await put(admin, { video: { fpsNum: 60, fpsDen: 1 }, encoder: { bitrateKbps: 3000 } });
    expect(fps.statusCode).toBe(409);
    expect(fps.json()).toEqual({ error: 'Stop the show to change the picture size or frame rate.', code: 'obs_video_refused', group: 'video', groups: ['video', 'encoder'] });
    const size = await put(admin, { vertical: { width: 720, height: 1280 } });
    expect(size.json()).toMatchObject({ error: 'Stop the vertical to change its size.', group: 'verticalSize' });
    const sound = await put(admin, { audio: { sampleRate: 44100 } });
    expect(sound.json()).toMatchObject({ error: 'Stop the show to change the audio. It applies after Restart video.', group: 'audio' });
    // Nothing changed, and the show is still being sent: neither Relay nor the engine stopped it.
    expect(await settings()).toEqual(before);
    expect(obs.status().state).toBe('running');
    const outputs = (await (await fetch(`http://127.0.0.1:${stubPort}/healthz`)).json()) as { outputs: Record<string, string> };
    expect(outputs.outputs).toEqual({ landscape: 'live', vertical: 'live' });
    expect(services.repos.audit.list({ limit: 50 }).filter((e) => e.action === 'obs.stop' || e.action === 'obs.restart')).toEqual([]);
  }, 30_000);

  it('the vertical canvas switch needs no stop, but off under a show is asked first, at the write; Relay hears of the switch at once', async () => {
    const admin = login('admin');
    // The vertical is being sent (the test before this one). Whatever the page knew, the server asks.
    expect((await settings()).sending.vertical).toBe(true);
    const asked = await put(admin, { vertical: { enabled: false } });
    expect(asked.statusCode).toBe(409);
    expect(asked.json()).toEqual({ error: 'The vertical is being sent. Turning the vertical canvas off ends the vertical picture of the show. Turn it off?', code: 'confirm_required', group: 'verticalEnabled', groups: ['verticalEnabled'] });
    expect((await settings()).vertical?.enabled).toBe(true); // nothing changed
    expect((await put(admin, { vertical: { enabled: false }, confirm: false })).statusCode).toBe(409);
    // Turning it ON is never asked, and neither is anything else that carries no such risk.
    expect((await put(admin, { vertical: { enabled: true } })).statusCode).toBe(200);
    // The person said yes: it is switched, with no stop.
    const res = await put(admin, { vertical: { enabled: false }, confirm: true });
    expect(res.statusCode).toBe(200);
    expect(res.json<VideoSettingsSaved>()).toMatchObject({ groups: ['verticalEnabled'], restartNeeded: false });
    expect(res.json<VideoSettingsSaved>().settings?.vertical?.enabled).toBe(false);
    // Not at the next 5 s look: the save asks for the health to be read now.
    await waitFor(() => obs.status().health?.verticalCanvas === false, 3_000, 'the status to say the canvas is off');
    await put(admin, { vertical: { enabled: true } });
    await stub('health', { outputs: null });
    await waitFor(() => obs.status().health?.outputs.vertical !== 'live', 15_000, 'nothing being sent');
    // With nothing being sent there is nothing to ask: one call switches it.
    expect((await put(admin, { vertical: { enabled: false } })).statusCode).toBe(200);
    expect((await put(admin, { vertical: { enabled: true } })).statusCode).toBe(200);
    // `confirm` alone changes nothing and is not a setting.
    expect((await put(admin, { confirm: true })).statusCode).toBe(400);
  }, 30_000);

  it('the vertical canvas off where Relay cannot find out what is being sent: asked all the same, never switched on a guess', async () => {
    const admin = login('admin');
    expect((await settings()).vertical?.enabled).toBe(true);
    // The read of what is being sent fails once; the write itself would have gone through.
    await stub('video', { failReads: 1 });
    const asked = await put(admin, { vertical: { enabled: false } });
    expect(asked.statusCode).toBe(409);
    expect(asked.json()).toEqual({
      error: 'Relay couldn’t check whether the vertical is being sent right now. If it is, turning the vertical canvas off ends the vertical picture of the show. Turn it off?',
      code: 'confirm_required',
      group: 'verticalEnabled',
      groups: ['verticalEnabled'],
    });
    expect((await settings()).vertical?.enabled).toBe(true); // nothing changed
    // The person said yes: no read is needed, it is switched.
    await stub('video', { failReads: 1 });
    expect((await put(admin, { vertical: { enabled: false }, confirm: true })).statusCode).toBe(200);
    await stub('video', { failReads: 0 });
    expect((await put(admin, { vertical: { enabled: true } })).statusCode).toBe(200);
  }, 30_000);

  // Record on the dashboard (build step 7): POST /api/system/record, for admins and operators.
  it('Record: an operator starts, pauses, resumes and stops the recording; audited; the engine\'s "no" comes back in its words', async () => {
    const record = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'POST', url: '/api/system/record', headers, payload: payload as object });
    const operator = login('operator');
    expect((await record({}, { action: 'start' })).statusCode).toBe(401);
    for (const body of [{}, { action: 'erase' }, { action: 'start', path: '/tmp/x.mkv' }]) expect((await record(operator, body)).statusCode, JSON.stringify(body)).toBe(400);
    expect(obs.status().health?.record).toMatchObject({ active: false, paused: false });

    const started = await record(operator, { action: 'start' });
    expect(started.statusCode).toBe(200);
    expect(started.headers['cache-control']).toBe('no-store');
    expect(started.json<RecordResponse>().record).toMatchObject({ active: true, paused: false });
    expect(started.json<RecordResponse>().record?.timecode).toMatch(/^00:00:0\d\.\d{3}$/);
    // The status every page reads has it within the second, not at the next 5 s look.
    await waitFor(() => obs.status().health?.record?.active === true, 3_000, 'the status to say it records');
    const again = await record(login('admin'), { action: 'start' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'The record output is already running.', code: 'obs_record_refused' });

    expect((await record(operator, { action: 'pause' })).json<RecordResponse>().record).toMatchObject({ active: true, paused: true });
    expect((await record(operator, { action: 'pause' })).statusCode).toBe(409);
    expect((await record(operator, { action: 'resume' })).json<RecordResponse>().record).toMatchObject({ active: true, paused: false });
    const stopped = (await record(operator, { action: 'stop' })).json<RecordResponse>().record;
    expect(stopped).toMatchObject({ active: false, paused: false });
    // The file is a name: Relay never passes on a folder, whatever the engine says.
    expect(stopped?.lastFile).toMatch(/^stub-\d+\.mkv$/);
    expect((await record(operator, { action: 'stop' })).json()).toEqual({ error: 'The record output is not running.', code: 'obs_record_refused' });
    expect((await record(operator, { action: 'resume' })).statusCode).toBe(409);
    // Every action that happened is in the audit log, with who did it; the refused ones are not.
    const entries = services.repos.audit.list({ limit: 50 }).filter((e) => e.action === 'obs.record');
    expect(entries.map((e) => e.detail).reverse()).toEqual(['start', 'pause', 'resume', 'stop']);
    expect(entries.every((e) => e.username?.startsWith('operator-'))).toBe(true);
  }, 30_000);

  it('the recording\'s format and quality: saved for the next recording, during a show too; the engine\'s words for a value it has not', async () => {
    const admin = login('admin');
    const saved = await put(admin, { recording: { format: 'mp4', quality: 'HQ' } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<VideoSettingsSaved>()).toMatchObject({ groups: ['recording'], restartNeeded: false });
    expect(saved.json<VideoSettingsSaved>().settings?.recording).toMatchObject({ format: 'mp4', quality: 'HQ' });
    expect(services.repos.audit.list({ limit: 5 }).find((e) => e.action === 'obs.video')?.detail).toContain('recording: {"recording":{"format":"mp4","quality":"HQ"}}');
    const bad = await put(admin, { recording: { format: 'avi' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'format is one of mkv, mp4, mov, hybrid_mp4, fragmented_mp4, mpegts', code: 'invalid', group: 'recording' });
    // A show being sent does not hold it: the next recording uses it.
    await stub('health', { outputs: { landscape: 'live', vertical: null } });
    await waitFor(() => obs.status().health?.outputs.landscape === 'live', 15_000, 'the landscape to report sending');
    expect((await put(admin, { recording: { format: 'mkv' } })).statusCode).toBe(200);
    await stub('health', { outputs: null });
    await waitFor(() => obs.status().health?.outputs.landscape !== 'live', 15_000, 'nothing being sent');
    expect((await settings()).recording).toMatchObject({ format: 'mkv', quality: 'HQ' });
  }, 40_000);

  it('while a recording runs: its format and quality, the picture and the encoder are refused in words, the sound is not; the recording is never stopped', async () => {
    const admin = login('admin');
    const record = (action: string) => app.inject({ method: 'POST', url: '/api/system/record', headers: admin, payload: { action } });
    expect((await record('start')).statusCode).toBe(200);
    const before = await settings();
    expect(before.sending).toEqual({ landscape: false, vertical: false, recording: true });
    const format = await put(admin, { recording: { format: 'mov' } });
    expect(format.statusCode).toBe(409);
    expect(format.json()).toEqual({ error: 'Stop the recording to change its format or quality.', code: 'obs_video_refused', group: 'recording', groups: ['recording'] });
    const picture = await put(admin, { video: { fpsNum: 60, fpsDen: 1 } });
    expect(picture.statusCode).toBe(409);
    expect(picture.json()).toEqual({ error: 'Stop the recording to change the picture size or frame rate.', code: 'obs_video_refused', group: 'video', groups: ['video'] });
    // A recording can share the stream's encoder: it holds the bitrate and the preset too.
    const bitrate = await put(admin, { encoder: { bitrateKbps: before.encoder.bitrateKbps! + 100 } });
    expect(bitrate.statusCode).toBe(409);
    expect(bitrate.json()).toEqual({ error: 'Stop the recording to change the encoder or bitrate.', code: 'obs_video_refused', group: 'encoder', groups: ['encoder'] });
    expect(await settings()).toEqual(before);
    // The sound does not wait for a recording (it applies after Restart video).
    const sound = await put(admin, { audio: { channels: before.audio.channels === 2 ? 1 : 2 } });
    expect(sound.statusCode).toBe(200);
    expect((await put(admin, { audio: { channels: before.audio.channels } })).statusCode).toBe(200);
    // Still recording: nothing here stopped it.
    const health = (await (await fetch(`http://127.0.0.1:${stubPort}/healthz`)).json()) as { record: { active: boolean } };
    expect(health.record.active).toBe(true);
    expect((await record('stop')).statusCode).toBe(200);
    expect((await put(admin, { recording: { format: 'mov' } })).statusCode).toBe(200);
  }, 30_000);

  it('Advanced output: the format can be changed, the quality is not there to change; an engine from before recording settings has none', async () => {
    const admin = login('admin');
    await stub('video', { encoderMode: 'advanced' });
    expect((await settings()).recording).toMatchObject({ format: 'mov', quality: null, qualities: [] });
    const quality = await put(admin, { recording: { quality: 'Small' } });
    expect(quality.statusCode).toBe(409);
    expect(quality.json()).toMatchObject({ error: "This profile uses Advanced output; its recording quality can't be changed here.", code: 'obs_video_refused', group: 'recording' });
    expect((await put(admin, { recording: { format: 'mkv' } })).statusCode).toBe(200);
    await stub('video', { encoderMode: 'simple', recordingSettings: false });
    const old = await settings();
    expect(old.recording).toBeNull();
    expect(old.sending.recording).toBe(false);
    const refused = await put(admin, { recording: { format: 'mp4' } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ error: "This server's video has no recording settings.", group: 'recording' });
    await stub('video', { recordingSettings: true });
  }, 30_000);

  it('video not running: says so in words; an engine without the call says that', async () => {
    const admin = login('admin');
    await obs.stopNow();
    const down = await get(admin);
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    const refused = await put(admin, { encoder: { bitrateKbps: 3000 } });
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    const record = await app.inject({ method: 'POST', url: '/api/system/record', headers: admin, payload: { action: 'start' } });
    expect(record.statusCode).toBe(503);
    expect(record.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
  }, 60_000);
});

describe('Relay Pro', () => {
  it('has no video settings and no Record: the addresses answer 404', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-video-pro-'));
    vi.stubEnv('STUDIO', 'off');
    const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
      const read = await app.inject({ method: 'GET', url: '/api/system/video', headers });
      expect(read.statusCode).toBe(404);
      expect(read.json()).toMatchObject({ code: 'not_found' });
      const write = await app.inject({ method: 'PUT', url: '/api/system/video', headers, payload: { encoder: { bitrateKbps: 3000 } } });
      expect(write.statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: '/api/system/record', headers, payload: { action: 'start' } })).statusCode).toBe(404);
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
