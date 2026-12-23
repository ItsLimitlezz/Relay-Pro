import type { GuestFeed } from '@shared/guest-feeds';
import { describe, expect, it } from 'vitest';
import { cameraName, cameraRoom, cameraWait, GUIDE_START, guideReducer, nextCameraName, STEPS, summary, type Guide, type GuideAction } from './guide';

const feed = (slot: string, name: string, more: Partial<GuestFeed> = {}) => ({ slot, name, key: 'active', online: false, ...more }) as GuestFeed;
const play = (...actions: GuideAction[]): Guide => actions.reduce(guideReducer, GUIDE_START);

describe('the first-start guide, step by step', () => {
  it('goes through the four steps and no further, and back to the first and no further', () => {
    const next = { type: 'next' } as const;
    const back = { type: 'back' } as const;
    expect(STEPS.map((_, i) => play(...Array<GuideAction>(i).fill(next)).step)).toEqual(['template', 'camera', 'destination', 'done']);
    expect(play(next, next, next, next, next).step).toBe('done');
    expect(play(next, back, back).step).toBe('template');
  });

  it('keeps what was chosen when going back', () => {
    const g = play({ type: 'template', template: { id: 'com.example.a', name: 'A' } }, { type: 'next' }, { type: 'camera', camera: { slot: 's1', name: 'Stage camera' } }, { type: 'destination', name: 'One' }, { type: 'destination', name: 'Two' }, { type: 'back' });
    expect(g).toEqual({ step: 'template', chosen: { template: { id: 'com.example.a', name: 'A' }, camera: { slot: 's1', name: 'Stage camera' }, destinations: ['One', 'Two'] } });
    expect(guideReducer(g, { type: 'template', template: null }).chosen.template).toBeNull();
  });

  it('a camera without a name gets the first number that is free', () => {
    expect(nextCameraName([])).toBe('Camera 1');
    expect(nextCameraName([feed('a', 'camera 1'), feed('b', 'Camera 3')])).toBe('Camera 2');
    expect(cameraName('   ', [])).toBe('Camera 1');
    expect(cameraName('  Stage   camera ', [])).toBe('Stage camera');
  });

  it('where the camera is, and whether there is room for another', () => {
    const list = { guestFeeds: [feed('a', 'A'), feed('b', 'B', { online: true }), feed('c', 'C', { key: 'revoked' })], maxSlots: 4 };
    expect(['a', 'b', 'c', 'd'].map((slot) => cameraWait(list, slot))).toEqual(['waiting', 'connected', 'no-key', 'gone']);
    expect(cameraRoom(list)).toBe('room');
    expect(cameraRoom({ ...list, maxSlots: 3 })).toBe('full');
    expect(cameraRoom({ guestFeeds: [], maxSlots: 0 })).toBe('off');
  });

  it('the last step says what there will be, and what there will not', () => {
    expect(summary(GUIDE_START.chosen).map((s) => s.text.split('.')[0])).toEqual(['None for now', 'None for now', 'Nowhere new']);
    expect(summary({ template: { id: 'x', name: 'Chat' }, camera: { slot: 's', name: 'Stage camera' }, destinations: ['One', 'Two'] }).map((s) => s.text)).toEqual([
      'One overlay from "Chat", on top of the picture',
      '"Stage camera", in your first scene',
      'One, Two',
    ]);
  });
});
