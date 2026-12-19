import { afterEach, describe, expect, it } from 'vitest';
import { blockMessage, guestFeedProblem } from './feed-codec.js';
import { shellNav, shellResponse } from './shell.js';
import { SWITCHER, VIDEO, VIDEO_CAP, wordsAreMax, wordsFor } from './words.js';

afterEach(() => wordsFor('pro'));

describe('the two words of Relay Max', () => {
  it('are written once: the Switcher, and video', () => {
    expect([SWITCHER, VIDEO, VIDEO_CAP]).toEqual(['Switcher', 'video', 'Video']);
  });

  it('the menu item is the Switcher, and Relay Max hands both words to the pages not built from this code', () => {
    expect(shellNav('admin', true, true).find((item) => item.id === 'obs')).toEqual({ id: 'obs', label: SWITCHER, href: '/obs/' });
    const max = shellResponse({ username: 'alex', role: 'admin' }, true, undefined, true, 'max');
    expect(max.words).toEqual({ switcher: SWITCHER, video: VIDEO });
    // Relay Pro's answer has no such field at all.
    expect(Object.hasOwn(shellResponse({ username: 'alex', role: 'admin' }, true), 'words')).toBe(false);
  });
});

describe('messages both products write: Relay Pro keeps its words, Relay Max has its own', () => {
  const hevc = { reason: 'feed-video-codec', feed: 'landscape', codec: 'hevc' } as const;
  const guest = { online: true, video: { codec: 'hevc' } } as Parameters<typeof guestFeedProblem>[0];

  it('says nothing of the Switcher until it is told this is Relay Max', () => {
    expect(wordsAreMax()).toBe(false);
    expect(blockMessage(hevc, { platform: 'YouTube' })).toBe(
      'Landscape feed is HEVC. YouTube gets the stream unchanged and needs H.264. In CTD OBS: Relay dock → Send stream (switches to H.264), or Settings → Output → Video encoder: H.264. It starts by itself once the feed is H.264.',
    );
    expect(blockMessage({ ...hevc, feed: 'vertical' })).toContain('In CTD OBS: Relay dock → Send stream (switches to H.264), or the vertical stream\'s settings → Video encoder: H.264.');
    expect(blockMessage({ reason: 'feed-audio-codec', feed: 'landscape', codec: 'opus' })).toContain('In OBS: Settings → Output → Audio encoder: AAC.');
    expect(guestFeedProblem(guest, 'Cam 2')?.message).toContain('Relay passes guest feeds to CTD OBS unchanged and needs H.264.');
  });

  it('Relay Max: the fix is in the Switcher, and no OBS on a computer is named', () => {
    wordsFor('max');
    expect(wordsAreMax()).toBe(true);
    const said = [
      blockMessage(hevc, { platform: 'YouTube' }),
      blockMessage({ ...hevc, feed: 'vertical' }),
      blockMessage({ reason: 'feed-audio-codec', feed: 'landscape', codec: 'opus' }),
      guestFeedProblem(guest, 'Cam 2')?.message ?? '',
    ];
    expect(said[0]).toBe("Landscape feed is HEVC. YouTube gets the stream unchanged and needs H.264. Set the Switcher's video encoder to H.264. It starts by itself once the feed is H.264.");
    expect(said[1]).toContain("Set the Switcher's video encoder to H.264.");
    expect(said[2]).toContain("Set the Switcher's audio encoder to AAC.");
    expect(said[3]).toContain('Relay passes guest feeds to the Switcher unchanged and needs H.264.');
    for (const text of said) expect(text).not.toMatch(/\bOBS\b/);
    wordsFor('pro');
    expect(wordsAreMax()).toBe(false);
  });
});
