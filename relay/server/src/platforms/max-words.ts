// A platform's own description (its fields, notes and set-up steps: PlatformInfo) as Relay Max
// shows it. The drivers describe themselves once, in Relay Pro's words, where the picture always
// comes from an OBS on the customer's computer. In Relay Max it comes from its own OBS or
// from any program, so the sentences that name OBS (and Relay's old name) are replaced where the
// descriptions leave the server (http/routes/platforms.ts). max-words.test.ts fails when a driver
// gains a sentence that is not covered here.
//
// Only words a person reads: ids, keys and option values stay as they are.

import type { PlatformInfo } from '../../../shared/types.js';

const DIRECT = 'Another program sends Dual Format directly';

// In this order: whole sentences first, then what is left of a name.
const WORDS: readonly (readonly [string, string])[] = [
  ['OBS sends Dual Format directly', DIRECT],
  ['OBS streams to Twitch itself with Enhanced Broadcasting and the Aitum Vertical canvas', 'that program streams to Twitch itself with Enhanced Broadcasting, both shapes at once'],
  ['OBS streams to Twitch itself', 'that program streams to Twitch itself'],
  ['the resolution and frame rate OBS sends on the landscape feed', 'the resolution and frame rate of the landscape feed'],
  ['the resolution and frame rate of the Aitum Vertical feed', 'the resolution and frame rate of the vertical feed'],
  ['OBS Studio (same requests as real OBS)', 'A desktop video program (what most streamers use)'],
  ['Relay tells Twitch it is OBS Studio with the GPU you pick', 'Relay tells Twitch it is a desktop video program with the GPU you pick'],
  ['while OBS is still streaming', 'while the feed is still coming in'],
  // The page they are on: Relay Max has no dashboard of its own, and Meta's is Meta's.
  ["The dashboard's test mode always", 'Test mode always'],
  ["(the dashboard's test mode always uses it)", '(Test mode always uses it)'],
  ['4. In the dashboard, customize', "4. In Meta's dashboard, customize"],
  ['CTD Relay', 'Relay Max'],
];

/** Text that is only a name typed into an example. */
const WHOLE: Readonly<Record<string, string>> = { OBS: 'Relay Max' };

const KEPT = new Set(['id', 'key', 'value', 'type', 'target', 'default', 'consoleUrl']);

function say<T>(value: T): T {
  if (typeof value === 'string') {
    let out: string = WHOLE[value] ?? value;
    for (const [pro, max] of WORDS) out = out.replaceAll(pro, max);
    return out as T;
  }
  if (Array.isArray(value)) return value.map((v: unknown) => say(v)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, KEPT.has(k) ? v : say(v)])) as T;
  }
  return value;
}

/** The description in Relay Max's words. */
export function platformInfoInMax(info: PlatformInfo): PlatformInfo {
  return say(info);
}
