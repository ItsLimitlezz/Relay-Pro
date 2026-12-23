import { describe, expect, it, vi } from 'vitest';
import type { FirstStartResponse } from '@shared/first-start';
import { createFirstStartStore } from './first-start';

const NEW: FirstStartResponse = { state: 'new', show: true };
const DONE: FirstStartResponse = { state: 'done', show: false };

describe('whether the first-start guide is on screen', () => {
  it('asks the server once per person, and shows what it says', async () => {
    const ask = vi.fn(async () => NEW);
    const store = createFirstStartStore(ask);
    const heard = vi.fn();
    store.subscribe(heard);
    expect(store.get()).toEqual({ known: false, show: false });
    await Promise.all([store.load('a'), store.load('a')]);
    expect(store.get()).toEqual({ known: true, show: true });
    expect([ask.mock.calls.length, heard.mock.calls.length]).toEqual([1, 1]);
    ask.mockResolvedValue(DONE);
    await store.load('b');
    expect(store.get()).toEqual({ known: true, show: false });
  });

  it('a request that fails shows nothing, and is asked again', async () => {
    const ask = vi.fn(async (): Promise<FirstStartResponse> => Promise.reject(new Error('down')));
    const store = createFirstStartStore(ask);
    await store.load('a');
    expect(store.get()).toEqual({ known: true, show: false });
    ask.mockImplementation(async () => NEW);
    await store.load('a');
    expect(store.get().show).toBe(true);
  });

  it('what the person did here stands, whatever an answer on its way says', async () => {
    let answer!: (r: FirstStartResponse) => void;
    const store = createFirstStartStore(() => new Promise((resolve) => (answer = resolve)));
    const loading = store.load('a');
    store.open();
    answer(DONE);
    await loading;
    expect(store.get().show).toBe(true);
    store.close();
    expect(store.get()).toEqual({ known: true, show: false });
    await store.load('a'); // not asked again: it would only say the same
    expect(store.get().show).toBe(false);
  });

  it('opened from Settings before anything was asked, it stays open; the next person has their own answer', async () => {
    const store = createFirstStartStore(async () => DONE);
    store.open();
    await store.load('a');
    expect(store.get().show).toBe(true);
    await store.load('b');
    expect(store.get().show).toBe(false);
  });
});
