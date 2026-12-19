// Relay Max, the Recordings page: what the video engine has recorded, as Relay lists it for a
// signed-in person. The engine keeps the files (its own recordings folder) and says them by name,
// never by path; Relay lists, downloads and deletes them through the engine's own calls
// (GET /api/recordings, GET and DELETE /api/recordings/<name>, loopback only, signed identity)
// and keeps no copy and no index.

import { VIDEO } from './words.js';

/** An engine from before it could list its recordings: said as a fact, with what comes next. */
export const RECORDINGS_TOO_OLD = `This version of ${VIDEO} has no recordings to list here.`;
export const RECORDINGS_LATER = `What Record records is listed here once ${VIDEO} is updated.`;

export interface Recording {
  /** The file's name. Never a path: a name with a slash, a backslash or a control character is not one. */
  name: string;
  /** Bytes. */
  size: number;
  /** Seconds, when the engine could read it from the file; null otherwise, and while it is still being recorded. */
  duration: number | null;
  /** When the file was made (ISO 8601). */
  created: string;
  /** Still being written: it can be neither downloaded nor deleted until the recording is stopped. */
  recording: boolean;
}

/** GET /api/system/recordings. */
export interface RecordingsResponse {
  /** Newest first. */
  recordings: Recording[];
  /** Free and whole size of the disk the recordings are on, in bytes; null when the engine could not say. */
  freeBytes: number | null;
  totalBytes: number | null;
}

/** Below this much free space the page warns: about 3 hours of a 6,000 kbps recording. */
export const RECORDINGS_LOW_FREE_BYTES = 8 * 1024 ** 3;

/**
 * A recording's name as Relay takes one: a plain file name. The engine checks it again against
 * what its folder lists right now; this keeps anything that is not a name from being sent at all.
 */
export function isRecordingName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

const amount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** The engine's answer, read field by field: only named files with a size get through. */
export function readRecordings(raw: unknown): RecordingsResponse | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.recordings)) return null;
  const recordings: Recording[] = [];
  for (const item of o.recordings) {
    if (item === null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const size = amount(r.size);
    if (!isRecordingName(r.name) || size === null) continue;
    const created = typeof r.created === 'string' && !Number.isNaN(Date.parse(r.created)) ? new Date(Date.parse(r.created)).toISOString() : '';
    recordings.push({ name: r.name, size, duration: amount(r.duration), created, recording: r.recording === true });
  }
  return { recordings, freeBytes: amount(o.freeBytes), totalBytes: amount(o.totalBytes) };
}

/** Whether the page should warn that the disk is nearly full. Unknown free space is no warning. */
export function recordingsLowSpace(freeBytes: number | null): boolean {
  return freeBytes !== null && freeBytes < RECORDINGS_LOW_FREE_BYTES;
}
