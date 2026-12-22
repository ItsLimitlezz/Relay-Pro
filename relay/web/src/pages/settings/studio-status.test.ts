import { describe, expect, it } from 'vitest';
import { studioStatusLine, studioStatusSettling } from './studio-status';

describe('studioStatusLine (Settings › About, "Overlays and shows")', () => {
  it('running, with how often it was restarted', () => {
    expect(studioStatusLine({ state: 'running', restarts: 0, problem: null })).toEqual({ tone: 'success', label: 'Running', detail: null });
    expect(studioStatusLine({ state: 'running', restarts: 1, problem: null }).detail).toBe('Restarted once since Relay started.');
    expect(studioStatusLine({ state: 'running', restarts: 3, problem: null }).detail).toBe('Restarted 3 times since Relay started.');
  });

  it('starting and restarting', () => {
    expect(studioStatusLine({ state: 'starting', restarts: 0, problem: null })).toMatchObject({ tone: 'info', label: 'Starting…', detail: null });
    expect(studioStatusLine({ state: 'restarting', restarts: 2, problem: null })).toMatchObject({ tone: 'warn', label: 'Restarting…' });
  });

  it('switched off is not a problem', () => {
    expect(studioStatusLine({ state: 'disabled', restarts: 0, problem: null })).toMatchObject({ tone: 'neutral', label: 'Off' });
    expect(studioStatusLine({ state: 'stopped', restarts: 0, problem: null })).toMatchObject({ tone: 'neutral', label: 'Stopped', detail: null });
  });

  it('not running because of a problem: what to do, never the server\'s own text (it can name paths)', () => {
    const problem = 'CTD Overlay was not found (no src/main.js in /app/overlay or /overlay); set OVERLAY_DIR, or STUDIO=off';
    for (const state of ['disabled', 'stopped'] as const) {
      const line = studioStatusLine({ state, restarts: 0, problem });
      expect(line).toMatchObject({ tone: 'danger', label: 'Not running' });
      expect(line.detail).toContain('restart Relay');
      expect(line.detail).not.toContain('/app');
      expect(line.detail).not.toContain('OVERLAY_DIR');
    }
  });

  it('asks again only while it is on its way', () => {
    expect(studioStatusSettling({ state: 'starting' })).toBe(true);
    expect(studioStatusSettling({ state: 'restarting' })).toBe(true);
    expect(studioStatusSettling({ state: 'running' })).toBe(false);
    expect(studioStatusSettling({ state: 'disabled' })).toBe(false);
    expect(studioStatusSettling(null)).toBe(false);
  });
});
