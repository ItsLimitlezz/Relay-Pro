import { describe, expect, it } from 'vitest';
import { shellResponse } from '@shared/shell';
import { createStudioStateStore, readStoredStudio, readStoredStudioAnswer, storeStudio, STUDIO_HOLD_MS, STUDIO_STORAGE_KEY } from './shell';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}
const blocked = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};
const answer = (studio: boolean) => shellResponse({ username: 'alex', role: 'admin' }, studio);

describe('whether the Studio is on (the menu\'s Studio items)', () => {
  it('remembers the last answer in this browser; off when there is none', () => {
    expect(readStoredStudio(memoryStorage())).toBe(false);
    expect(readStoredStudio(memoryStorage({ [STUDIO_STORAGE_KEY]: 'yes' }))).toBe(false);
    expect(readStoredStudio(null)).toBe(false);
    expect(readStoredStudio(blocked)).toBe(false);
    const storage = memoryStorage();
    storeStudio(true, storage);
    expect(readStoredStudio(storage)).toBe(true);
    storeStudio(false, storage);
    expect(readStoredStudio(storage)).toBe(false);
    expect(() => storeStudio(true, blocked)).not.toThrow();
  });

  it('tells a remembered "off" from nothing remembered', () => {
    expect(readStoredStudioAnswer(memoryStorage())).toBeNull();
    expect(readStoredStudioAnswer(memoryStorage({ [STUDIO_STORAGE_KEY]: 'yes' }))).toBeNull();
    expect(readStoredStudioAnswer(null)).toBeNull();
    expect(readStoredStudioAnswer(blocked)).toBeNull();
    expect(readStoredStudioAnswer(memoryStorage({ [STUDIO_STORAGE_KEY]: '0' }))).toBe(false);
    expect(readStoredStudioAnswer(memoryStorage({ [STUDIO_STORAGE_KEY]: '1' }))).toBe(true);
  });

  it('with nothing remembered the answer is not known until the server gives it: the menu waits, then is drawn once', async () => {
    for (const storage of [memoryStorage(), blocked, null]) {
      let answerNow: (r: ReturnType<typeof answer>) => void = () => {};
      const store = createStudioStateStore(() => new Promise((resolve) => (answerNow = resolve)), storage);
      const seen: string[] = [];
      store.subscribe(() => seen.push(JSON.stringify(store.state())));
      expect(store.state()).toEqual({ enabled: false, known: false });
      const first = store.state();
      const loading = store.load('u1');
      expect(store.state()).toBe(first); // the same object until something changes
      answerNow(answer(true));
      await loading;
      expect(store.state()).toEqual({ enabled: true, known: true });
      expect(seen).toEqual(['{"enabled":true,"known":true}']); // one change: never Relay's items alone first
    }
  });

  it('a remembered answer is known at once, on or off', () => {
    for (const [stored, enabled] of [['1', true], ['0', false]] as const) {
      const store = createStudioStateStore(async () => answer(enabled), memoryStorage({ [STUDIO_STORAGE_KEY]: stored }));
      expect(store.state()).toEqual({ enabled, known: true });
    }
  });

  it('a request that fails, or takes too long, ends the wait with the Studio off; a late answer still counts', async () => {
    const failing = createStudioStateStore(async () => {
      throw new Error('offline');
    }, memoryStorage());
    await failing.load('u1');
    expect(failing.state()).toEqual({ enabled: false, known: true });

    let giveUp: (() => void) | null = null;
    let waited = 0;
    let cleared = 0;
    const timers = {
      set: (fn: () => void, ms: number) => {
        giveUp = fn;
        waited = ms;
        return 1;
      },
      clear: () => void cleared++,
    };
    let answerNow: (r: ReturnType<typeof answer>) => void = () => {};
    const slow = createStudioStateStore(() => new Promise((resolve) => (answerNow = resolve)), memoryStorage(), { timers });
    const loading = slow.load('u1');
    expect(waited).toBe(STUDIO_HOLD_MS);
    expect(slow.state()).toEqual({ enabled: false, known: false });
    (giveUp as (() => void) | null)?.();
    expect(slow.state()).toEqual({ enabled: false, known: true });
    answerNow(answer(true));
    await loading;
    expect(slow.state()).toEqual({ enabled: true, known: true });
    expect(cleared).toBe(1);

    // Nothing to wait for when the answer is remembered: no timer.
    waited = 0;
    const known = createStudioStateStore(async () => answer(true), memoryStorage({ [STUDIO_STORAGE_KEY]: '1' }), { timers });
    await known.load('u1');
    expect(waited).toBe(0);
  });

  it('starts from the remembered answer, then takes the server\'s', async () => {
    const storage = memoryStorage({ [STUDIO_STORAGE_KEY]: '1' });
    const store = createStudioStateStore(async () => answer(false), storage);
    let changes = 0;
    store.subscribe(() => changes++);
    expect(store.get()).toBe(true);
    await store.load('u1');
    expect(store.get()).toBe(false);
    expect(changes).toBe(1);
    expect(storage.data.get(STUDIO_STORAGE_KEY)).toBe('0');
  });

  it('asks once per signed-in person, and again after a failed request', async () => {
    let calls = 0;
    let fail = true;
    const store = createStudioStateStore(async () => {
      calls++;
      if (fail) throw new Error('offline');
      return answer(true);
    }, memoryStorage());
    await store.load('u1');
    expect(store.get()).toBe(false); // the last answer stays
    fail = false;
    await store.load('u1');
    expect(store.get()).toBe(true);
    await store.load('u1');
    expect(calls).toBe(2);
    await store.load('u2');
    expect(calls).toBe(3);
  });

  it('tells no one when the answer is what was remembered', async () => {
    const store = createStudioStateStore(async () => answer(true), memoryStorage({ [STUDIO_STORAGE_KEY]: '1' }));
    let changes = 0;
    const off = store.subscribe(() => changes++);
    await store.load('u1');
    expect(changes).toBe(0);
    off();
  });
});
