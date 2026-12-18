// Relay Max, Settings › Health and logs: what an admin may read of Relay's log (log-view.ts).
// Fake keys and RFC 5737 / RFC 3849 addresses only.

import { describe, expect, it } from 'vitest';
import { createLogBuffer, formatLogLine, LOG_LINE_MAX, maskLogText } from './log-view.js';

const KEY = 'live_123456789_AbCdEfGhIjKlMnOpQrStUv';
const PUBLIC = '203.0.113.7';

describe('maskLogText', () => {
  it('a stream key and a public address never leave: in an address, in a parameter, alone', () => {
    const line = `publish failed for rtmp://${PUBLIC}:1935/live/${KEY}?key=${KEY}: I/O error; peer ${PUBLIC}:51234; passphrase=${KEY} streamid=publish:live/main:key=${KEY}`;
    const masked = maskLogText(line);
    expect(masked).not.toContain(KEY);
    expect(masked).not.toContain(PUBLIC);
    expect(masked).toBe('publish failed for rtmp://[address]: I/O error; peer [address]:51234; passphrase=[redacted] streamid=[redacted]');
  });

  it('any scheme keeps only the scheme: the host is an address, the path and query carry keys', () => {
    expect(maskLogText('GET https://relay.example.com/api/v1/x?token=abc123456 and srt://[2001:db8::1]:8890?streamid=x')).toBe('GET https://[address] and srt://[address]');
    expect(maskLogText('opened ws://198.51.100.20:4455/')).toBe('opened ws://[address]');
  });

  it('addresses alone: every IPv4 and bracketed IPv6 but this machine\'s own loopback', () => {
    expect(maskLogText('from 198.51.100.20, 192.168.1.20 and 10.0.0.4 via [2001:db8::2]:443')).toBe('from [address], [address] and [address] via [address]:443');
    expect(maskLogText('listening on 127.0.0.1:4860 and [::1]:4860, bound 0.0.0.0')).toBe('listening on 127.0.0.1:4860 and [::1]:4860, bound 0.0.0.0');
    // A version is not an address.
    expect(maskLogText('ffmpeg 7.1.2.300 with libx264 0.164.3108')).toBe('ffmpeg 7.1.2.300 with libx264 0.164.3108');
  });

  it('tokens, bearer values, secrets in JSON and e-mail addresses', () => {
    expect(maskLogText('token ctd_pat_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA used')).toBe('token [redacted] used');
    expect(maskLogText('Authorization: Bearer eyJhbGciOi.payload.sig-123')).toBe('Authorization: Bearer [redacted]');
    expect(maskLogText('{"streamKey":"live_abc","password":"hunter2hunter2","secret":"s3cr3t-value","profile":"main"}')).toBe('{"streamKey":"[redacted]","password":"[redacted]","secret":"[redacted]","profile":"main"}');
    expect(maskLogText('invite sent to someone@example.com')).toBe('invite sent to [email]');
  });

  it('a name that ends in key, secret or token is masked whatever stands before it in the name', () => {
    const SECRET = 'sk_live_9f8e7d6c5b4a3f2e1d0c';
    for (const line of [
      `api_key=${SECRET}`,
      `client_secret=${SECRET} for the app`,
      `x-api-key: ${SECRET}`,
      `{"apiKey":"${SECRET}"}`,
      `auth_token: ${SECRET}`,
      `refresh_token=${SECRET}&grant_type=refresh`,
      `stream_key=${SECRET}`,
      `X-Auth-Token: ${SECRET}`,
      `obs.ws-password=${SECRET}`,
    ]) {
      expect(maskLogText(line), line).not.toContain(SECRET);
      expect(maskLogText(line), line).toContain('[redacted]');
    }
    expect(maskLogText(`api_key=${SECRET}&user=ana`)).toBe('api_key=[redacted]&user=ana');
    expect(maskLogText(`client_secret: ${SECRET}, retrying`)).toBe('client_secret: [redacted], retrying');
  });

  it('bearer and basic values in any case', () => {
    const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.abc.def';
    for (const line of [`authorization: bearer ${TOKEN}`, `Authorization: Bearer ${TOKEN}`, `AUTHORIZATION: BEARER ${TOKEN}`, `proxy-authorization: basic ${TOKEN}`]) {
      expect(maskLogText(line), line).not.toContain(TOKEN);
    }
    expect(maskLogText(`authorization: bearer ${TOKEN}`)).toBe('authorization: bearer [redacted]');
  });

  it('leaves what is not a secret as it is', () => {
    const plain = 'Landscape feed online: 1920x1080 30 fps h264 6000 kbit/s (profile default)';
    expect(maskLogText(plain)).toBe(plain);
  });
});

describe('formatLogLine', () => {
  it('time, level, the part of Relay, the message, then what else the line said', () => {
    const line = formatLogLine(JSON.stringify({ level: 40, time: Date.parse('2026-12-18T02:00:00.000Z'), pid: 7, hostname: 'box', mod: 'obs', msg: 'CTD OBS stopped', code: 1, restarts: 2 }));
    expect(line).toBe('2026-12-18T02:00:00.000Z WARN [obs] CTD OBS stopped {"code":1,"restarts":2}');
  });

  it('masks what a field carries, cuts a line that is too long, and drops what is not a log line', () => {
    const line = formatLogLine(JSON.stringify({ level: 30, time: 0, msg: `pushing to rtmp://${PUBLIC}/app/${KEY}`, peer: PUBLIC, err: `connect ECONNREFUSED ${PUBLIC}:1935` }))!;
    expect(line).not.toContain(KEY);
    expect(line).not.toContain(PUBLIC);
    expect(line).toContain('pushing to rtmp://[address]');
    expect(formatLogLine(JSON.stringify({ level: 30, time: 0, msg: 'x'.repeat(5000) }))!.length).toBe(LOG_LINE_MAX + 1);
    expect(formatLogLine('not json')).toBeNull();
    expect(formatLogLine('[1,2]')).toBeNull();
    expect(formatLogLine(JSON.stringify({ level: 30, time: 0, msg: 'two\nlines' }))).toBe('1970-01-01T00:00:00.000Z INFO two lines');
  });
});

describe('createLogBuffer', () => {
  it('keeps the last lines, masked as they come in, oldest first', () => {
    const buffer = createLogBuffer(3);
    for (let i = 1; i <= 5; i++) buffer.stream.write(`${JSON.stringify({ level: 30, time: i, msg: `line ${i} from ${PUBLIC}` })}\n`);
    expect(buffer.tail(10)).toEqual(['1970-01-01T00:00:00.003Z INFO line 3 from [address]', '1970-01-01T00:00:00.004Z INFO line 4 from [address]', '1970-01-01T00:00:00.005Z INFO line 5 from [address]']);
    expect(buffer.tail(1)).toEqual(['1970-01-01T00:00:00.005Z INFO line 5 from [address]']);
    expect(buffer.tail(0)).toEqual([]);
    // Several lines in one write, and a write that is not a line.
    buffer.stream.write(`${JSON.stringify({ level: 50, time: 6, msg: 'a' })}\n${JSON.stringify({ level: 50, time: 7, msg: 'b' })}\nrubbish\n`);
    expect(buffer.tail(2)).toEqual(['1970-01-01T00:00:00.006Z ERROR a', '1970-01-01T00:00:00.007Z ERROR b']);
  });
});
