import { describe, expect, it } from 'vitest';
import { suggestVideoOverlayName, VIDEO_OVERLAY_NAME_MAX, videoOverlayName } from './video-overlays.js';

/** What the overlay half takes for a name (overlay/: the slug of an overlay). */
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

describe('the name of an overlay made from a template', () => {
  it('is what the person typed, as the overlay half writes names', () => {
    expect(videoOverlayName('Lower third')).toBe('lower-third');
    expect(videoOverlayName('  Café — Été 2026!  ')).toBe('cafe-ete-2026');
    expect(videoOverlayName('--already-fine--')).toBe('already-fine');
    expect(videoOverlayName('!!! …')).toBe('');
    for (const typed of ['x'.repeat(200), `${'ab '.repeat(60)}`, `${'x'.repeat(62)} y`, '9 lives']) {
      expect(videoOverlayName(typed)).toMatch(SLUG);
      expect(videoOverlayName(typed).length).toBeLessThanOrEqual(VIDEO_OVERLAY_NAME_MAX);
      expect(videoOverlayName(typed)).not.toMatch(/-$/);
    }
  });

  it('is suggested from the template, and never one that is taken', () => {
    expect(suggestVideoOverlayName('Text clock', [])).toBe('text-clock');
    expect(suggestVideoOverlayName('Text clock', ['text-clock', 'text-clock-2'])).toBe('text-clock-3');
    expect(suggestVideoOverlayName('時計', [])).toBe('overlay');
    expect(suggestVideoOverlayName('x'.repeat(200), ['x'.repeat(56)])).toMatch(SLUG);
  });
});
