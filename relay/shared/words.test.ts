import { afterEach, describe, expect, it } from 'vitest';
import { blockMessage, guestFeedProblem, guestShowsInObs } from './feed-codec.js';
import { shellResponse } from './shell.js';
import { SWITCHER, VIDEO, VIDEO_CAP, wordsAreMax, wordsFor } from './words.js';

afterEach(() => wordsFor('pro'));

describe('the two words of Relay Max', () => {
  it('are written once: OBS, and video', () => {
    expect([SWITCHER, VIDEO, VIDEO_CAP]).toEqual(['OBS', 'video', 'Video']);
  });

  it('Relay Max hands both words to the pages not built from this code', () => {
    const max = shellResponse({ username: 'alex', role: 'admin' }, true, undefined, true, 'max');
    expect(max.words).toEqual({ switcher: SWITCHER, video: VIDEO });
    // Relay Pro's answer has no such field at all.
    expect(Object.hasOwn(shellResponse({ username: 'alex', role: 'admin' }, true), 'words')).toBe(false);
  });
});

describe('messages both products write: Relay Pro keeps its words, Relay Max has its own', () => {
  const hevc = { reason: 'feed-video-codec', feed: 'landscape', codec: 'hevc' } as const;
  const guest = { online: true, video: { codec: 'hevc' } } as Parameters<typeof guestFeedProblem>[0];
  const opus = { online: true, video: { codec: 'h264' }, audio: { codec: 'opus' } } as Parameters<typeof guestFeedProblem>[0];
  const av1 = { online: true, video: { codec: 'av1' } } as Parameters<typeof guestFeedProblem>[0];

  it('says nothing of OBS until it is told this is Relay Max', () => {
    expect(wordsAreMax()).toBe(false);
    expect(blockMessage(hevc, { platform: 'YouTube' })).toBe(
      'Landscape feed is HEVC. YouTube gets the stream unchanged and needs H.264. In CTD OBS: Relay dock → Send stream (switches to H.264), or Settings → Output → Video encoder: H.264. It starts by itself once the feed is H.264.',
    );
    expect(blockMessage({ ...hevc, feed: 'vertical' })).toContain('In CTD OBS: Relay dock → Send stream (switches to H.264), or the vertical stream\'s settings → Video encoder: H.264.');
    expect(blockMessage({ reason: 'feed-audio-codec', feed: 'landscape', codec: 'opus' })).toContain('In OBS: Settings → Output → Audio encoder: AAC.');
    expect(guestFeedProblem(guest, 'Cam 2')?.message).toBe(
      'Extra feed "Cam 2" is HEVC. Relay passes guest feeds to CTD OBS unchanged and needs H.264. Ask the guest to set their video encoder to H.264 (x264 or a hardware H.264 encoder).',
    );
    expect(guestFeedProblem(opus, 'Cam 2')?.message).toBe(
      'Extra feed "Cam 2" audio is Opus. Guest feeds need AAC audio, so players may get no sound. Ask the guest to set their audio encoder to AAC.',
    );
  });

  it('Relay Max: the fix is in OBS, and no OBS on a computer is named', () => {
    wordsFor('max');
    expect(wordsAreMax()).toBe(true);
    const said = [
      blockMessage(hevc, { platform: 'YouTube' }),
      blockMessage({ ...hevc, feed: 'vertical' }),
      blockMessage({ reason: 'feed-audio-codec', feed: 'landscape', codec: 'opus' }),
      guestFeedProblem(guest, 'Cam 2')?.message ?? '',
      guestFeedProblem(opus, 'Cam 2')?.message ?? '',
      guestFeedProblem(av1, 'Cam 2')?.message ?? '',
    ];
    expect(said[0]).toBe("Landscape feed is HEVC. YouTube gets the stream unchanged and needs H.264. Set OBS's video encoder to H.264. It starts by itself once the feed is H.264.");
    expect(said[1]).toContain("Set OBS's video encoder to H.264.");
    expect(said[2]).toContain("Set OBS's audio encoder to AAC.");
    // A phone's app calls it H.265 or HEVC; its own setting is the one to change. This OBS shows it all the same.
    expect(said[3]).toBe('"Cam 2" sends H.265 (HEVC) video. It shows in OBS, but it can\'t be watched in the browser. H.264 works in both: set it in the camera or its app.');
    expect(said[4]).toBe('"Cam 2" sends Opus audio, so it may have no sound. Set the audio codec to AAC in the camera or its app.');
    expect(said[5]).toBe('"Cam 2" sends AV1 video, which isn\'t supported here. Set the video codec to H.264 in the camera or its app.');
    for (const text of said) expect(text).not.toMatch(/CTD OBS|dock|the OBS/);
    expect([guest, av1, opus].map((g) => guestShowsInObs(guestFeedProblem(g, 'Cam 2')))).toEqual([true, false, true]);
    wordsFor('pro');
    expect(wordsAreMax()).toBe(false);
    // A CTD OBS on somebody's computer gets the feed over HLS, which is H.264 only.
    expect([guest, av1, opus].map((g) => guestShowsInObs(guestFeedProblem(g, 'Cam 2')))).toEqual([false, false, true]);
  });
});
