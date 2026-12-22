// Which kinds of chat lines are shown: comments, events (subs, gifts, raids…) and joins ("dj_fan
// joined" on Instagram and TikTok). The Chat page and the dashboard's chat panel share one choice,
// kept per browser (localStorage); storage access is guarded because it can throw or be unavailable.

import { useCallback, useState } from 'react';
import type { ChatMessage } from '@shared/types';

export type ChatLineKind = 'chat' | 'events' | 'joins';
export const CHAT_LINE_KINDS: readonly ChatLineKind[] = ['chat', 'events', 'joins'];

/** The kinds shown; empty means everything. */
export type ChatKinds = ReadonlySet<ChatLineKind>;

export function chatLineKind(m: Pick<ChatMessage, 'kind' | 'join'>): ChatLineKind {
  if (m.kind !== 'event') return 'chat';
  return m.join === true ? 'joins' : 'events';
}

export function filterChatKinds(chat: ChatMessage[], kinds: ChatKinds): ChatMessage[] {
  return kinds.size === 0 ? chat : chat.filter((m) => kinds.has(chatLineKind(m)));
}

export function countChatKinds(chat: readonly ChatMessage[]): Record<ChatLineKind, number> {
  const counts = { chat: 0, events: 0, joins: 0 };
  for (const m of chat) counts[chatLineKind(m)]++;
  return counts;
}

/** Every kind picked is the same as none picked: everything. */
function normalized(kinds: ChatKinds): ChatKinds {
  return kinds.size === CHAT_LINE_KINDS.length ? new Set() : kinds;
}

export function toggleChatKind(kinds: ChatKinds, kind: ChatLineKind): ChatKinds {
  const next = new Set(kinds);
  if (!next.delete(kind)) next.add(kind);
  return normalized(next);
}

/** "chat,events": what is stored, and a stable key for the set. */
export function chatKindsKey(kinds: ChatKinds): string {
  return CHAT_LINE_KINDS.filter((k) => kinds.has(k)).join(',');
}

export function parseChatKinds(raw: string | null | undefined): ChatKinds {
  const words = (raw ?? '').split(',');
  return normalized(new Set(CHAT_LINE_KINDS.filter((k) => words.includes(k))));
}

export const CHAT_KINDS_STORAGE_KEY = 'ctd.chatKinds';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readChatKinds(storage: StorageLike | null = browserStorage()): ChatKinds {
  try {
    return parseChatKinds(storage?.getItem(CHAT_KINDS_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

export function writeChatKinds(kinds: ChatKinds, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(CHAT_KINDS_STORAGE_KEY, chatKindsKey(kinds));
  } catch {
    // Not saved: the choice still holds until the page is left.
  }
}

export function useChatKinds(): [ChatKinds, (next: ChatKinds) => void] {
  const [kinds, setKinds] = useState<ChatKinds>(() => readChatKinds());
  const change = useCallback((next: ChatKinds) => {
    setKinds(next);
    writeChatKinds(next);
  }, []);
  return [kinds, change];
}
