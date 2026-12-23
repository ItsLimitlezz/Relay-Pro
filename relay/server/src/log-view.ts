// Relay Max, Settings › Health and logs (docs/relay-pro/ONE-APP.md): the last lines of Relay's own
// log, kept in memory so an admin can read them in the web UI, with addresses, keys and tokens
// masked. The log on the container's output is not changed by this: it is a copy, taken as each
// line is written (main.ts tees the logger into `stream`).
//
// What is masked, in every line that leaves this file (maskLogText):
// - any address with a scheme (rtmp://…, srt://…, https://…): only the scheme stays. The host is
//   an address, and the path and the query are where stream keys travel.
// - `key=…`, `passphrase=…`, `token=…` and the like, wherever they stand, and names that end in
//   such a word (`api_key=…`, `client_secret: …`, `x-api-key: …`);
// - IPv4 and bracketed IPv6 addresses, except this machine's own loopback;
// - e-mail addresses;
// - Relay's own API tokens (ctd_pat_…) and bearer values;
// - the first-run setup code (the banner and its field: whoever reads it can create the first
//   admin), and the IDs of API tokens (`tokenId`, `token_id`, `fromTokenId`): an ID is not the
//   token, but it names one, and the page says tokens are masked.
// The logger already redacts the fields it knows hold secrets; this is the second net, for text
// inside messages (an FFmpeg line echoed into a message, an error from a platform).

import type { DestinationStream } from 'pino';
import { API_TOKEN_PREFIX } from './db/api-tokens-repo.js';
import { maxLogText } from './max-words.js';

export const MASKED_ADDRESS = '[address]';
export const MASKED_SECRET = '[redacted]';
export const MASKED_EMAIL = '[email]';

const URL_RE = /\b([a-z][a-z0-9+.-]{1,15}):\/\/[^\s'"<>]+/gi;
// Punctuation that ends the sentence, not the address ("rtmp://host/app/key: I/O error").
const TRAILING_PUNCT_RE = /[:,.;)}]+$/;
// A name that ends in one of these words, whatever stands before it in the name: key, api_key,
// x-api-key, apiKey, client_secret, auth_token. Masking one value too many costs nothing here.
const SECRET_PARAM_RE = /(?<![A-Za-z0-9])([A-Za-z0-9_.-]{0,40}(?:key|pass|password|passphrase|token|streamid|secret|sig|signature|credential|credentials))(=|:\s?|"\s?:\s?"?)([^&\s'"<>,;)}\]]+)/gi;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi; // any case: "authorization: bearer …"
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const IPV4_RE = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
const IPV6_RE = /\[[0-9a-f:.%]{2,45}\]/gi;
const TOKEN_RE = new RegExp(`${API_TOKEN_PREFIX}[A-Za-z0-9_-]{8,}`, 'g');
// The setup code's own shape (security/setup-code.ts: three groups of four capitals and digits from
// its alphabet, no 0/O/1/I), wherever it stands, and whatever a field named setupCode or setup_code
// holds. Not inside a longer run of groups: a UUID's middle is not a setup code.
const SETUP_CODE_RE = /(?<![A-Za-z0-9-])[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}(?![A-Za-z0-9-])/g;
const SETUP_FIELD_RE = /(setup[_-]?code)("\s?:\s?"?|=|:\s*)([^&\s'"<>,;)}\]]+)/gi;
// A name that ends in tokenId or token_id, in any case.
const TOKEN_ID_RE = /(?<![A-Za-z0-9])([A-Za-z0-9_.-]{0,40}token[_-]?id)("\s?:\s?"?|=|:\s?)([^&\s'"<>,;)}\]]+)/gi;

/** One line of text as it may be shown to an admin: see the top of this file. */
export function maskLogText(text: string): string {
  return text
    .replace(TOKEN_RE, MASKED_SECRET)
    .replace(SETUP_FIELD_RE, (_m, name: string, sep: string) => `${name}${sep}${MASKED_SECRET}`)
    .replace(SETUP_CODE_RE, MASKED_SECRET)
    .replace(TOKEN_ID_RE, (_m, name: string, sep: string) => `${name}${sep}${MASKED_SECRET}`)
    .replace(BEARER_RE, (_m, kind: string) => `${kind} ${MASKED_SECRET}`)
    .replace(URL_RE, (m, scheme: string) => `${scheme}://${MASKED_ADDRESS}${TRAILING_PUNCT_RE.exec(m)?.[0] ?? ''}`)
    .replace(SECRET_PARAM_RE, (_m, name: string, sep: string) => `${name}${sep}${MASKED_SECRET}`)
    .replace(EMAIL_RE, MASKED_EMAIL)
    .replace(IPV6_RE, (m) => (m === '[::1]' ? m : MASKED_ADDRESS))
    .replace(IPV4_RE, (m, a: string, b: string, c: string, d: string) => {
      const parts = [a, b, c, d].map(Number);
      if (parts.some((n) => n > 255)) return m; // a version number, not an address
      return parts[0] === 127 || m === '0.0.0.0' ? m : MASKED_ADDRESS;
    });
}

const LEVELS: Record<number, string> = { 10: 'TRACE', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };
/** The logger's own fields: said in the line's fixed part, or of no use to a reader. */
const OWN_FIELDS = new Set(['level', 'time', 'pid', 'hostname', 'msg', 'mod', 'v']);
/** The longest line kept: a line is for reading, not for carrying a dump. */
export const LOG_LINE_MAX = 2000;

/** One line of the logger's JSON as a person reads it: time, level, the part of Relay, the message, then what else it said. */
export function formatLogLine(json: string): string | null {
  let entry: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    entry = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const time = typeof entry.time === 'number' && Number.isFinite(entry.time) ? new Date(entry.time).toISOString() : '';
  const level = LEVELS[Number(entry.level)] ?? 'INFO';
  const mod = typeof entry.mod === 'string' && entry.mod ? `[${entry.mod}] ` : '';
  const msg = typeof entry.msg === 'string' ? entry.msg : '';
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) if (!OWN_FIELDS.has(k)) rest[k] = v;
  const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
  const line = maskLogText(`${time} ${level} ${mod}${msg}${extra}`.replace(/[\r\n]+/g, ' ').trim());
  return line.length > LOG_LINE_MAX ? `${line.slice(0, LOG_LINE_MAX)}…` : line;
}

export interface LogBuffer {
  /** Where the logger writes its copy (one or more JSON lines per call). */
  stream: DestinationStream;
  /** The last `n` lines, oldest first. */
  tail(n: number): string[];
}

/** The last `max` lines of the log, masked as they come in (nothing unmasked is ever kept), in Relay Max's words. */
export function createLogBuffer(max = 2000): LogBuffer {
  const lines: string[] = [];
  return {
    stream: {
      write(chunk: string): void {
        for (const raw of String(chunk).split('\n')) {
          if (!raw) continue;
          const line = formatLogLine(raw);
          if (line === null) continue;
          lines.push(maxLogText(line));
          if (lines.length > max) lines.splice(0, lines.length - max);
        }
      },
    },
    tail: (n) => (n >= lines.length ? [...lines] : lines.slice(lines.length - Math.max(0, Math.floor(n)))),
  };
}

const buffers = new WeakMap<object, LogBuffer>();
export function bindLogBuffer(services: object, buffer: LogBuffer): void {
  buffers.set(services, buffer);
}
/** Relay's log as kept for the web UI: null in Relay Pro, which has no such view. */
export function logBufferOf(services: object): LogBuffer | null {
  return buffers.get(services) ?? null;
}
