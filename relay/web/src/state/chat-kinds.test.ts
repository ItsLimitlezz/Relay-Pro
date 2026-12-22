import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@shared/types';
import { chatKindsKey, chatLineKind, countChatKinds, filterChatKinds, parseChatKinds, readChatKinds, toggleChatKind, writeChatKinds, type ChatLineKind } from './chat-kinds';

const line = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  platform: 'instagram',
  destinationId: 'd',
  author: { name: 'dj_fan' },
  text: 'hi',
  ts: '2026-01-01T00:00:00.000Z',
  kind: 'message',
  ...over,
});
const chat = [
  line('msg'),
  line('sub', { kind: 'event', alert: { kind: 'subscription', user: { name: 'dj_fan' } } }),
  line('join', { kind: 'event', join: true }),
  line('request', { kind: 'event' }),
];
const set = (...k: ChatLineKind[]) => new Set(k);
const ids = (m: ChatMessage[]) => m.map((x) => x.id);

describe('chat line kinds', () => {
  it('tells comments, events and joins apart', () => {
    expect(chat.map(chatLineKind)).toEqual(['chat', 'events', 'joins', 'events']);
    expect(chatLineKind({ kind: 'message', join: true })).toBe('chat');
    expect(countChatKinds(chat)).toEqual({ chat: 1, events: 2, joins: 1 });
  });

  it('filters: everything, one kind, or everything but joins', () => {
    expect(filterChatKinds(chat, set())).toBe(chat);
    expect(ids(filterChatKinds(chat, set('chat')))).toEqual(['msg']);
    expect(ids(filterChatKinds(chat, set('joins')))).toEqual(['join']);
    expect(ids(filterChatKinds(chat, set('chat', 'events')))).toEqual(['msg', 'sub', 'request']);
  });

  it('toggles without changing the old set; all three is everything', () => {
    const one = set('chat');
    expect([...toggleChatKind(one, 'events')]).toEqual(['chat', 'events']);
    expect([...one]).toEqual(['chat']);
    expect(toggleChatKind(one, 'chat').size).toBe(0);
    expect(toggleChatKind(set('chat', 'events'), 'joins').size).toBe(0);
  });

  it('is stored per browser, and survives junk and blocked storage', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(readChatKinds(storage).size).toBe(0);
    writeChatKinds(set('joins', 'chat'), storage);
    expect(chatKindsKey(readChatKinds(storage))).toBe('chat,joins');
    expect([...parseChatKinds('nope,events')]).toEqual(['events']);
    expect(parseChatKinds('chat,events,joins').size).toBe(0);
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readChatKinds(blocked).size).toBe(0);
    expect(() => writeChatKinds(set('chat'), blocked)).not.toThrow();
  });
});
