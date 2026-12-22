import { CHAT_LINE_KINDS, toggleChatKind, type ChatKinds, type ChatLineKind } from '../state/chat-kinds';
import { cx } from './utils';

const LABEL: Readonly<Record<ChatLineKind, string>> = { chat: 'Chat', events: 'Events', joins: 'Joins' };
const HINT: Readonly<Record<ChatLineKind, string>> = {
  chat: 'What people write',
  events: 'Follows, subs, gifts, raids and other events',
  joins: 'Who joined (Instagram and TikTok)',
};

export interface ChatKindFilterProps {
  /** The kinds shown; empty means everything. */
  kinds: ChatKinds;
  onChange: (next: ChatKinds) => void;
  /** Lines of each kind, shown on its chip. */
  counts?: Readonly<Record<ChatLineKind, number>>;
  className?: string;
}

/** Chips that pick which kinds of chat lines are shown. Chat and Events together hide the joins. */
export function ChatKindFilter({ kinds, onChange, counts, className }: ChatKindFilterProps) {
  return (
    <div className={cx('chips', className)} role="group" aria-label="Filter by type">
      <button type="button" className="chip is-text" aria-pressed={kinds.size === 0} onClick={() => onChange(new Set())}>
        Everything
      </button>
      {CHAT_LINE_KINDS.map((k) => (
        <button key={k} type="button" className="chip is-text" title={HINT[k]} aria-pressed={kinds.has(k)} onClick={() => onChange(toggleChatKind(kinds, k))}>
          {LABEL[k]}
          {counts && <span className="chip-count">{counts[k]}</span>}
        </button>
      ))}
    </div>
  );
}
