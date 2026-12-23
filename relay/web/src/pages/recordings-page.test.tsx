// The Recordings page (Relay Max, item V): what it shows of each file, who gets Delete, the disk's
// free space and its warning, and every state of the list.

import type { RecordingsResponse } from '@shared/recordings';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DELETE_RECORDING_CONSEQUENCE, freeSpaceText, LOW_SPACE_TEXT, recordingHref, recordingLength, RecordingsView } from './RecordingsPage';

const GIB = 1024 ** 3;
const LIST: RecordingsResponse = {
  recordings: [
    { name: '2026-12-18 04-00-00.mkv', size: 3 * GIB, duration: 3723.4, created: '2026-12-18T04:00:00.000Z', recording: false },
    { name: 'Señal principal #1 (final).mp4', size: 1536, duration: null, created: '', recording: false },
  ],
  freeBytes: 120 * GIB,
  totalBytes: 500 * GIB,
};
const noop = () => {};
const view = (o: Partial<Parameters<typeof RecordingsView>[0]> = {}) =>
  renderToStaticMarkup(<RecordingsView list={LIST} error={null} loading={false} isAdmin deleting={null} onReload={noop} onDelete={async () => undefined} {...o} />);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('what the page says of a recording', () => {
  it('its length as a clock, a dash when the file does not say, and that it is still being recorded', () => {
    expect(recordingLength({ duration: 3723.4, recording: false })).toBe('1:02:03');
    expect(recordingLength({ duration: 59, recording: false })).toBe('00:59');
    expect(recordingLength({ duration: null, recording: false })).toBe('—');
    expect(recordingLength({ duration: null, recording: true })).toBe('Recording…');
  });

  it('its download address is its name as one path segment', () => {
    expect(recordingHref('2026-12-18 04-00-00.mkv')).toBe('/api/system/recordings/2026-12-18%2004-00-00.mkv');
    expect(recordingHref('Señal #1 50%.mp4')).toBe('/api/system/recordings/Se%C3%B1al%20%231%2050%25.mp4');
    expect(recordingHref('a?b&c.mkv')).toBe('/api/system/recordings/a%3Fb%26c.mkv');
  });

  it('the free space, or what is known of it', () => {
    expect(freeSpaceText({ freeBytes: 120 * GIB, totalBytes: 500 * GIB })).toBe('120 GB free of 500 GB');
    expect(freeSpaceText({ freeBytes: 1.5 * GIB, totalBytes: null })).toBe('1.5 GB free');
    expect(freeSpaceText({ freeBytes: null, totalBytes: 500 * GIB })).toBeNull();
  });
});

describe('the page', () => {
  it('lists name, date, length and size, with Download; an admin also gets Delete, asked first', () => {
    const out = view();
    const said = text(out);
    expect(said).toContain('2 recordings');
    expect(said).toContain('120 GB free of 500 GB');
    expect(said).toContain('2026-12-18 04-00-00.mkv');
    expect(said).toContain('1:02:03');
    expect(said).toContain('3 GB');
    expect(said).toContain('Señal principal #1 (final).mp4');
    expect(said).toContain('Date unknown');
    expect(said).toContain('1.5 KB');
    expect(said).toContain('Recordings are made on this server and stay here until an administrator deletes them.');
    expect(out).toContain('href="/api/system/recordings/2026-12-18%2004-00-00.mkv"');
    expect(out).toContain('download="2026-12-18 04-00-00.mkv"');
    expect(out.match(/>Download</g)).toHaveLength(2);
    expect(out.match(/>(<[^>]+>)*Delete</g)).toHaveLength(2);
    expect(DELETE_RECORDING_CONSEQUENCE).toBe('The file is deleted from this server for good. Download it first if you want to keep it.');
    expect(out).not.toContain('data-testid="recordings-low-space"');
  });

  it('an operator downloads and has no Delete', () => {
    const out = view({ isAdmin: false });
    expect(out.match(/>Download</g)).toHaveLength(2);
    expect(out).not.toMatch(/Delete/);
  });

  it('a file still being recorded is marked and has neither Download nor Delete', () => {
    const out = view({ list: { ...LIST, recordings: [{ name: 'now.mkv', size: 10, duration: null, created: '2026-12-18T05:00:00.000Z', recording: true }, LIST.recordings[0]!] } });
    expect(text(out)).toContain('Stop the recording to download it.');
    expect(text(out)).toContain('Recording…');
    expect(out).not.toContain('href="/api/system/recordings/now.mkv"');
    expect(out.match(/>Download</g)).toHaveLength(1);
  });

  it('low disk space is a warning with how much is left and what to do', () => {
    const out = view({ list: { ...LIST, freeBytes: 2 * GIB } });
    expect(out).toContain('data-testid="recordings-low-space"');
    expect(out).toContain('role="alert"');
    expect(text(out)).toContain('2 GB free of 500 GB.');
    expect(text(out)).toContain(LOW_SPACE_TEXT);
    // Unknown free space: no claim either way.
    const unknown = view({ list: { ...LIST, freeBytes: null } });
    expect(unknown).not.toContain('recordings-low-space');
    expect(unknown).not.toContain('recordings-free');
  });

  it('none yet, not read yet, and a read that failed', () => {
    const none = view({ list: { recordings: [], freeBytes: 120 * GIB, totalBytes: 500 * GIB } });
    expect(text(none)).toContain('No recordings yet');
    expect(text(none)).toContain('Press Record in the Studio to record what OBS sends.');
    expect(text(view({ list: null }))).toContain('Reading the recordings…');
    const failed = view({ list: null, error: 'Video is not running.' });
    expect(text(failed)).toContain('Couldn’t read the recordings');
    expect(text(failed)).toContain('Video is not running.');
    expect(failed).toMatch(/>(<[^>]+>)*Try again</);
    // An engine from before it could list recordings: a fact with what comes next, no Try again.
    const old = view({ list: null, error: 'This version of video has no recordings to list here.' });
    expect(text(old)).toContain('Not with this version of video');
    expect(text(old)).toContain('This version of video has no recordings to list here. What Record records is listed here once video is updated.');
    expect(text(old)).not.toContain('Couldn’t read');
    expect(old).not.toMatch(/>(<[^>]+>)*Try again</);
    // A refresh that failed keeps the last list on screen, and says so.
    expect(text(view({ error: 'Video is not running.' }))).toContain('Couldn’t refresh: Video is not running. Showing the last list.');
    // An empty last list too: "No recordings yet" alone would pass an old answer off as the current one.
    const staleNone = view({ list: { recordings: [], freeBytes: 120 * GIB, totalBytes: 500 * GIB }, error: 'Video is not running.' });
    expect(text(staleNone)).toContain('Couldn’t refresh: Video is not running. Showing the last list.');
    expect(text(staleNone)).toContain('No recordings yet');
    expect(none).not.toContain('data-testid="recordings-stale"');
  });

  it('one delete at a time; nothing on the page names a folder or the engine', () => {
    const out = view({ deleting: '2026-12-18 04-00-00.mkv' });
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(<[^>]+>)*Delete/);
    expect(text(view())).not.toMatch(/CTD OBS|\/data|\/recordings\//);
  });
});
