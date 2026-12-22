import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatKindFilter } from './ChatKindFilter';

describe('ChatKindFilter', () => {
  it('shows the choice, and counts only when given', () => {
    const all = renderToStaticMarkup(<ChatKindFilter kinds={new Set()} onChange={() => undefined} />);
    expect(all).toMatch(/aria-pressed="true"[^>]*>Everything/);
    expect(all.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(all).not.toContain('chip-count');
    const some = renderToStaticMarkup(<ChatKindFilter kinds={new Set(['chat', 'events'])} onChange={() => undefined} counts={{ chat: 7, events: 2, joins: 9 }} />);
    expect(some).toMatch(/aria-pressed="false"[^>]*>Everything/);
    expect(some).toMatch(/aria-pressed="true"[^>]*>Chat<span class="chip-count">7/);
    expect(some).toMatch(/aria-pressed="true"[^>]*>Events<span class="chip-count">2/);
    expect(some).toMatch(/aria-pressed="false"[^>]*>Joins<span class="chip-count">9/);
  });
});
