// Settings in the two products: Relay Pro's words name the OBS on the person's own computer;
// Relay Max makes the picture itself, so the same boxes are explained without one.
import { afterEach, describe, expect, it, vi } from 'vitest';

async function wordsAs(edition: 'pro' | 'max') {
  vi.resetModules();
  vi.doMock('../../edition', () => ({ EDITION: edition, IS_MAX: edition === 'max', PRODUCT_NAME: edition === 'max' ? 'Relay Max' : 'Relay Pro' }));
  const general = await import('./GeneralTab');
  const api = await import('./ApiTab');
  return { ingest: general.INGEST_HOST_WHO, grace: general.GRACE_WHAT, builtIn: api.BUILT_IN_TOKEN_HELP };
}

afterEach(() => {
  vi.doUnmock('../../edition');
  vi.resetModules();
});

// Each test loads both tabs anew: seconds on a busy machine.
describe('Settings › General and the built-in tokens, in words', { timeout: 60_000 }, () => {
  it('Relay Pro: as they always were', async () => {
    const pro = await wordsAs('pro');
    expect(pro.ingest).toBe('Host OBS uses in the RTMP server URL.');
    expect(pro.grace).toBe('How long to wait after OBS disconnects before ending the stream everywhere. Covers short OBS reconnects.');
    expect(pro.builtIn).toBe("Relay Pro issues this token for its built-in overlays and shows. It can't be revoked here.");
  });

  it('Relay Max: no OBS of the person\'s own, and no "Studio"', async () => {
    const max = await wordsAs('max');
    expect(max.ingest).toBe('The host in the addresses a camera or another program sends video to.');
    expect(max.grace).toBe('How long to wait after the video stops arriving before ending the stream everywhere. Covers short breaks.');
    expect(max.builtIn).toBe("Relay Max issues this token for a part it runs itself: its built-in overlays and shows, or the video engine of this server. It can't be revoked here.");
    for (const words of Object.values(max)) expect(words).not.toMatch(/OBS|Studio|Relay Pro|CTD/);
  });
});
