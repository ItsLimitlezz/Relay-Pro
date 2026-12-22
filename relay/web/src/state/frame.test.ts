// The frame from the first paint (state/frame.ts): who it was last drawn for, remembered in this
// browser, checked when read back, and dropped when they sign out.

import { describe, expect, it } from 'vitest';
import { BRAND_STORAGE_KEY, BUILD_STORAGE_KEY, forgetPerson, PERSON_STORAGE_KEY, readBuild, readPerson, storeBuild, storePerson, STUDIO_FRAME_STORAGE_KEY } from './frame';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}
const blocked = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};
const ALEX = { id: 'u-1', username: 'alex', role: 'admin' as const };
const kept = (value: unknown) => memoryStorage({ [PERSON_STORAGE_KEY]: typeof value === 'string' ? value : JSON.stringify(value) });

describe('who the frame was last drawn for', () => {
  it('is remembered with the product, and read back as it was stored', () => {
    const storage = memoryStorage();
    expect(readPerson(storage)).toBeNull();
    // More of the user than the frame needs is not kept.
    storePerson({ ...ALEX, totpEnabled: true, createdAt: '2026-12-01T00:00:00.000Z', lastLoginAt: null } as typeof ALEX, 'Relay Pro', storage);
    expect(readPerson(storage)).toEqual(ALEX);
    expect(JSON.parse(storage.data.get(PERSON_STORAGE_KEY) ?? '')).toEqual({ v: 1, ...ALEX });
    // The product, for the Studio's first paint (overlay/src/ui/first-paint.js).
    expect(storage.data.get(BRAND_STORAGE_KEY)).toBe('Relay Pro');
    storePerson({ id: 'u-2', username: 'sam', role: 'operator' }, 'Relay Max', storage);
    expect(readPerson(storage)).toEqual({ id: 'u-2', username: 'sam', role: 'operator' });
    expect(storage.data.get(BRAND_STORAGE_KEY)).toBe('Relay Max');
  });

  it('holds nothing secret: an id, a name and a role', () => {
    const storage = memoryStorage();
    storePerson(ALEX, 'Relay Pro', storage);
    expect(Object.keys(JSON.parse(storage.data.get(PERSON_STORAGE_KEY) ?? '')).sort()).toEqual(['id', 'role', 'username', 'v']);
    expect([...storage.data.keys()].sort()).toEqual([BRAND_STORAGE_KEY, PERSON_STORAGE_KEY].sort());
  });

  it('is nobody when what is stored is not what was written: checked like any other input', () => {
    for (const junk of [
      '',
      'alex',
      '{"v":1,',
      'null',
      '[]',
      { ...ALEX },
      { v: 2, ...ALEX },
      { v: 1, ...ALEX, id: '' },
      { v: 1, ...ALEX, id: 7 },
      { v: 1, ...ALEX, id: 'x'.repeat(101) },
      { v: 1, ...ALEX, username: '   ' },
      { v: 1, ...ALEX, username: ['alex'] },
      { v: 1, ...ALEX, username: 'a'.repeat(65) },
      { v: 1, ...ALEX, role: 'owner' },
      { v: 1, ...ALEX, role: undefined },
      `{"v":1,"id":"u-1","username":"alex","role":"admin","more":"${'x'.repeat(1000)}"}`,
    ]) {
      expect(readPerson(kept(junk)), JSON.stringify(junk).slice(0, 60)).toBeNull();
    }
    expect(readPerson(null)).toBeNull();
    expect(readPerson(blocked)).toBeNull();
    expect(() => storePerson(ALEX, 'Relay Pro', blocked)).not.toThrow();
    expect(() => forgetPerson(blocked)).not.toThrow();
  });

  it('is forgotten on a sign-out, here and in the Studio; the product stays', () => {
    const storage = memoryStorage({ [STUDIO_FRAME_STORAGE_KEY]: '{"v":1}', 'relaypro.studio': '1' });
    storePerson(ALEX, 'Relay Pro', storage);
    storeBuild(BUILD, storage);
    forgetPerson(storage);
    expect(readPerson(storage)).toBeNull();
    expect(readBuild(storage)).toBeNull();
    expect([...storage.data.keys()].sort()).toEqual([BRAND_STORAGE_KEY, 'relaypro.studio']);
  });
});

const BUILD = { version: '0.2.120', commit: 'd6b0c9e', buildDate: '2026-12-10T21:00:00.000Z', apiRevision: '1.24' };

describe('the build the bottom line last named', () => {
  it('is remembered as the server answered, and read back as it was stored', () => {
    const storage = memoryStorage();
    expect(readBuild(storage)).toBeNull();
    storeBuild({ ...BUILD, more: 'not kept' } as typeof BUILD, storage);
    expect(readBuild(storage)).toEqual(BUILD);
    expect(JSON.parse(storage.data.get(BUILD_STORAGE_KEY) ?? '')).toEqual({ v: 1, ...BUILD });
    // A local build has no commit and no date.
    storeBuild({ ...BUILD, commit: null, buildDate: null }, storage);
    expect(readBuild(storage)).toEqual({ ...BUILD, commit: null, buildDate: null });
  });

  it('is nothing when what is stored is not what was written: a commit is hex digits, the line links to it', () => {
    for (const junk of [
      '',
      '{"v":1,',
      '[]',
      { ...BUILD },
      { v: 2, ...BUILD },
      { v: 1, ...BUILD, version: '<b>1</b>' },
      { v: 1, ...BUILD, version: '' },
      { v: 1, ...BUILD, version: 7 },
      { v: 1, ...BUILD, commit: '../../evil' },
      { v: 1, ...BUILD, commit: 'd6b0c9e?x=1' },
      { v: 1, ...BUILD, commit: undefined },
      { v: 1, ...BUILD, buildDate: 'yesterday' },
      { v: 1, ...BUILD, buildDate: 7 },
      { v: 1, ...BUILD, apiRevision: '1.24 <script>' },
      { v: 1, ...BUILD, apiRevision: undefined },
      `{"v":1,"version":"0.2.120","commit":null,"buildDate":null,"apiRevision":"1.24","more":"${'x'.repeat(500)}"}`,
    ]) {
      const storage = memoryStorage({ [BUILD_STORAGE_KEY]: typeof junk === 'string' ? junk : JSON.stringify(junk) });
      expect(readBuild(storage), JSON.stringify(junk).slice(0, 60)).toBeNull();
    }
    expect(readBuild(null)).toBeNull();
    expect(readBuild(blocked)).toBeNull();
    expect(() => storeBuild(BUILD, blocked)).not.toThrow();
  });
});
