import { describe, expect, it } from 'vitest';
import { shellResponse } from '@shared/shell';
import { createStudioStateStore, readStoredStudio, storeStudio, STUDIO_STORAGE_KEY } from './shell';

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
