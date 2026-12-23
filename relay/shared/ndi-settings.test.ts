// The engine's NDI answer, as Relay reads it (shared/ndi-settings.ts): a careful reader of an
// untrusted answer, so only what the contract lists gets through and an odd one is refused.

import { describe, expect, it } from 'vitest';
import { NDI_MODES, NDI_WORDS, readNdiState } from './ndi-settings.js';

const answer = {
  available: true,
  status: {
    mode: 'send',
    configured: 'send',
    paused: false,
    launchDisabled: false,
    loaded: true,
    version: '6.4.0.2',
    installed: '6.4.0.2',
    message: '',
    senders: 2,
    maxSenders: 8,
    dropped: 0,
    program: true,
    vertical: false,
    sendProgram: true,
    sendVertical: true,
  },
  filters: [{ sourceName: 'Program', filterName: 'NDI Send', enabled: true, state: 'running' }],
};

describe('the engine\'s NDI answer, as Relay reads it', () => {
  it('a full answer is read, and only what the contract lists gets through', () => {
    const read = readNdiState({ ...answer, secret: 'x', status: { ...answer.status, path: '/data/ndi' }, filters: [...answer.filters, 'nope', null, { sourceName: 'Cam', filterName: 'NDI Send', enabled: 1, state: 'ready' }] })!;
    expect(read).toEqual({
      available: true,
      status: answer.status,
      filters: [
        { sourceName: 'Program', filterName: 'NDI Send', enabled: true, state: 'running' },
        { sourceName: 'Cam', filterName: 'NDI Send', enabled: false, state: 'ready' },
      ],
    });
  });

  it('an engine without the NDI module reads as unavailable; an answer that is not one is null', () => {
    expect(readNdiState({ available: false })).toEqual({ available: false, status: null, filters: [] });
    expect(readNdiState({ available: false, status: answer.status })).toEqual({ available: false, status: null, filters: [] });
    for (const raw of [null, 'x', [], 7]) expect(readNdiState(raw), JSON.stringify(raw)).toBeNull();
  });

  it('a status that is not an NDI mode is not an answer', () => {
    expect(readNdiState({ available: true, status: { ...answer.status, mode: 'on' } })).toBeNull();
    expect(readNdiState({ available: true, status: { ...answer.status, configured: 'live' } })).toBeNull();
    expect(readNdiState({ available: true, status: null })).toBeNull();
    expect(readNdiState({ available: true })).toBeNull();
  });

  it('long strings are cut, and missing sendProgram/sendVertical default to true/false', () => {
    expect(NDI_MODES).toEqual(['off', 'send']);
    expect(NDI_WORDS.title).toBe('NDI®');
    const read = readNdiState({ available: true, status: { mode: 'off', configured: 'off', version: 'v'.repeat(300), installed: 'i'.repeat(300), message: 'm'.repeat(300), senders: -3.7, dropped: 'x' }, message: 'x'.repeat(400) })!;
    expect(read.status?.version).toBe('v'.repeat(200));
    expect(read.status?.installed).toBe('i'.repeat(200));
    expect(read.status?.message).toBe('m'.repeat(200));
    expect(read.message).toBe('x'.repeat(300));
    expect(read.status?.sendProgram).toBe(true);
    expect(read.status?.sendVertical).toBe(false);
    // Numbers are careful, too: negative or not a number is 0, and a fraction is cut down.
    expect(read.status?.senders).toBe(0);
    expect(read.status?.dropped).toBe(0);
    expect(readNdiState({ available: true, status: { mode: 'off', configured: 'off', senders: 2.9, maxSenders: 8.5 } })!.status).toMatchObject({ senders: 2, maxSenders: 8 });
  });
});