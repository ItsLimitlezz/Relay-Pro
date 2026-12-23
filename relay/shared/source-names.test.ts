import { describe, expect, it } from 'vitest';
import { isInternalName, knowsKind, overlaySourceName, plainSourceName, sourceGroup, sourceKindLabel, unversionedKind } from './source-names.js';

/** GetInputKindList of the engine in Relay Max's image, versioned names included (read 22 December 2026). */
const ENGINE_KINDS = [
  'ctd_live_source', 'ctd_live_audio_source', 'ctd_relay_feed_source', 'image_source', 'color_source_v3', 'slideshow_v2', 'alsa_input_capture', 'xshm_input_v2',
  'pulse_input_capture', 'pulse_output_capture', 'v4l2_input', 'browser_source', 'ffmpeg_source', 'text_ft2_source_v2',
];

describe('what a source is, in plain words', () => {
  it('every input kind of the engine has a word, versioned or not, and it is never the kind', () => {
    for (const kind of ENGINE_KINDS) {
      for (const k of [kind, unversionedKind(kind)]) {
        expect([k, knowsKind(k)]).toEqual([k, true]);
        expect(sourceKindLabel(k)).not.toMatch(/ctd|obs|relay|source|_|v\d|capture|ffmpeg|input/i);
      }
      expect(sourceKindLabel(kind)).toBe(sourceKindLabel(unversionedKind(kind)));
    }
  });

  it('says Camera, Web page, Overlay, Picture, Text', () => {
    expect(sourceKindLabel('ctd_relay_feed_source')).toBe('Camera');
    expect(sourceKindLabel('browser_source')).toBe('Web page');
    expect(sourceKindLabel('browser_source', true)).toBe('Overlay');
    expect(sourceKindLabel('image_source')).toBe('Picture');
    expect(sourceKindLabel('text_ft2_source_v2')).toBe('Text');
    expect([sourceGroup('ctd_relay_feed_source'), sourceGroup('browser_source', true), sourceGroup('ffmpeg_source'), sourceGroup('color_source_v3')]).toEqual(['camera', 'overlay', 'media', 'other']);
  });

  it('a kind nobody named, or none, is a Source; the kind is never repeated', () => {
    for (const kind of ['some_new_plugin_v9', '', null, undefined, 'constructor', '__proto__']) {
      expect(sourceKindLabel(kind)).toBe('Source');
      expect(sourceGroup(kind)).toBe('other');
    }
  });
});

describe('what a source is called', () => {
  it('a camera is what its feed is called, an overlay what the overlay is called', () => {
    expect(plainSourceName({ name: 'Ctd Relay Feed Source', kind: 'ctd_relay_feed_source', feedName: 'Stage camera' })).toBe('Stage camera');
    expect(plainSourceName({ name: 'Stage camera (Relay)', kind: 'ctd_relay_feed_source' })).toBe('Stage camera');
    expect(plainSourceName({ name: 'Camera 1 (camera)', kind: 'ctd_relay_feed_source' })).toBe('Camera 1');
    expect(plainSourceName({ name: 'Overlay: takeover', kind: 'browser_source' })).toBe('takeover'); // as Relay named them once
    expect(plainSourceName({ name: 'anything', kind: 'browser_source', overlayName: 'lower-third' })).toBe('lower-third');
  });

  it('an overlay\'s source is made under the overlay\'s own name, and says what it is only where that name is taken', () => {
    expect([1, 2, 3, 4].map((attempt) => overlaySourceName('text-clock', attempt))).toEqual(['text-clock', 'text-clock (overlay)', 'text-clock (overlay 2)', 'text-clock (overlay 3)']);
    expect(overlaySourceName('text-clock')).toBe('text-clock');
  });

  it('a name nobody gave becomes what it is', () => {
    for (const name of ['Ctd Relay Feed Source', 'CTD Relay Feed', 'ctd_relay_feed_source', 'CTD Relay Feed 2', 'Ctd Relay Feed Source (3)', 'CTD Relay Feed (Relay)', '']) {
      expect([name, plainSourceName({ name, kind: 'ctd_relay_feed_source' })]).toEqual([name, 'Camera']);
    }
    expect(plainSourceName({ name: 'Browser', kind: 'browser_source' })).toBe('Web page');
    expect(plainSourceName({ name: 'Color Source 2', kind: 'color_source_v3' })).toBe('Colour');
    expect(plainSourceName({ name: 'Text (FreeType 2)', kind: 'text_ft2_source_v2' })).toBe('Text');
  });

  it('a name a person gave stays as it is', () => {
    for (const [name, kind] of [['Camera 2', 'ctd_relay_feed_source'], ['Sponsor logo', 'image_source'], ['Scores', 'browser_source'], ['Break music (loud)', 'ffmpeg_source']] as const) {
      expect(isInternalName(name, kind)).toBe(false);
      expect(plainSourceName({ name, kind })).toBe(name);
    }
  });
});
