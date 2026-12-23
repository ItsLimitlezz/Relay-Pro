// Every platform's description in Relay Max's words (platforms/max-words.ts): a sentence a driver
// gains that names OBS fails here until it has its Relay Max wording.

import { describe, expect, it } from 'vitest';
import { FORBIDDEN } from '../../../scripts/max-words-scan.js';
import { platformInfoInMax } from './max-words.js';
import { createPlatformRegistry } from './registry.js';

const infos = createPlatformRegistry()
  .all()
  .map((d) => d.info);

/** Every text in a description, with where it stands. */
function texts(value: unknown, at = ''): [string, string][] {
  if (typeof value === 'string') return [[at, value]];
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => texts(v, at ? `${at}.${k}` : k));
  return [];
}

describe('a platform in Relay Max', () => {
  it.each(infos.map((info) => [info.id, info] as const))('%s: nothing a person reads names OBS or an old product', (_id, info) => {
    expect(texts(platformInfoInMax(info)).filter(([, text]) => FORBIDDEN.test(text))).toEqual([]);
  });

  it('keeps the fields, their keys and the values that are saved', () => {
    const keys = (info: (typeof infos)[number]) => info.destinationFields.map((f) => [f.key, f.type, f.default, f.options?.map((o) => o.value)]);
    for (const info of infos) expect(keys(platformInfoInMax(info))).toEqual(keys(info));
    const twitch = platformInfoInMax(infos.find((i) => i.id === 'twitch')!);
    expect(twitch.destinationFields.find((f) => f.key === 'dualFormat')?.options?.map((o) => o.label)).toContain('Another program sends Dual Format directly (app manages title + chat only)');
  });

  it('says Test mode, which is in the Studio, and whose dashboard it means', () => {
    const all = (id: string) => texts(platformInfoInMax(infos.find((i) => i.id === id)!)).map(([, text]) => text).join('\n');
    expect(all('youtube')).toContain('Who can watch each broadcast. Test mode always uses Private.');
    expect(all('facebook')).toContain('"Only me" is for test streams (Test mode always uses it).');
    expect(all('facebook')).toContain("4. In Meta's dashboard, customize that use case");
  });

  it('leaves the driver’s own description as it is', () => {
    const before = JSON.stringify(infos);
    infos.forEach(platformInfoInMax);
    expect(JSON.stringify(infos)).toBe(before);
    expect(before).toContain('OBS sends Dual Format directly');
  });
});
