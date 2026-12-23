// Relay Max: the Studio (pages/StudioDeskPage.tsx and components/desk/). The views with fixed
// states: what a person reads and can press when there is no scene, an empty one, a camera that is
// offline, one scene on both screens; what is said while video can't be worked; and that the row on
// top is the dashboard's own; the view and the dock as a person left them, and what the frame with the
// full Switcher makes of what is in it. What pressing does, and what fits, is in the browser test
// (studio-desk.ui.test.ts).

import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DeskSources, DeskState } from '@shared/desk';
import type { ServerObsHealth, ServerObsStatus } from '@shared/server-obs';
import type { SessionState } from '@shared/types';
import { SWITCHER } from '@shared/words';
import { AddListView, typedAddress, type AddListViewProps } from '../components/desk/AddToScene';
import { itemNote } from '../components/desk/DeskScenes';
import { TransitionBar, whyNoTake } from '../components/desk/DeskScreens';
import { levelText, meterFill, SoundRow } from '../components/desk/DeskSound';
import { DeskVideoNotice } from '../components/desk/DeskVideoNotice';
import { DeskDock } from '../components/desk/DeskDock';
import { DeskSwitcher } from '../components/desk/DeskSwitcher';
import { frameHolds, leavesFrame } from '../components/desk/switcher-embed';
import { DeskOrder, type Desk } from '../components/desk/use-desk';
import { AuthProvider } from '../state/auth';
import { clampDockWidth, DESK_STORAGE_PREFIX, DOCK_WIDTH, readDeskPrefs, storeDeskPrefs } from '../state/desk-view';
import { LiveProvider } from '../state/live';
import { StatusCard } from './DashboardPage';
import { DeskColumns, DeskViewSwitch } from './StudioDeskPage';
import { switcherWait } from './SwitcherPage';

// The right column reads what it needs itself, and has its own tests (components/desk/side/).
vi.mock('../components/desk/DeskSide', () => ({ DeskSide: () => <aside data-testid="desk-side" /> }));

const noop = () => undefined;
const desk = (state: DeskState | null, over: Partial<Desk> = {}): Desk => ({ state, error: null, busy: null, apply: async (work) => work(), run: async () => true, ...over });
const base: DeskState = {
  scenes: [
    { id: 's1', name: 'Wide' },
    { id: 's2', name: 'Interview' },
    { id: 's3', name: 'Break' },
  ],
  program: 's1',
  preview: 's2',
  items: [
    { id: 4, name: 'lower-third', kind: 'overlay', type: 'Overlay', shown: false },
    { id: 7, name: 'Stage camera', kind: 'camera', type: 'Camera', shown: true, online: false },
  ],
  transitions: [
    { name: 'Swirl', kind: 'other' },
    { name: 'Fade', kind: 'fade' },
    { name: 'Cut', kind: 'cut' },
  ],
  sound: [
    { id: 'i1', name: 'Stage camera', levelDb: -6, muted: false, onAir: true },
    { id: 'i2', name: 'Song', levelDb: 0, muted: true, onAir: false },
  ],
  changesWait: false,
};
const session: SessionState = { status: 'offline', autoGoLive: false, testMode: false, startedAt: null, feeds: [], destinations: [] } as unknown as SessionState;
/** The parts that ask who is signed in, and what is live. */
const inApp = (page: ReactNode) => renderToStaticMarkup(<AuthProvider><LiveProvider>{page}</LiveProvider></AuthProvider>);
const columns = (state: DeskState | null, over: Partial<Parameters<typeof DeskColumns>[0]> = {}) =>
  inApp(<DeskColumns desk={desk(state)} phone={false} session={session} fed profileId="default" notice={null} {...over} />);
/** The buttons of a page, by what a screen reader calls them, with whether they can be used. */
const buttons = (html: string): string[] =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, attrs, inside]) => `${/aria-label="([^"]*)"/.exec(attrs!)?.[1] ?? inside!.replace(/<[^>]+>/g, '')}${/aria-disabled="true"|disabled=""/.test(attrs!) ? ' (off)' : ''}`.replace(/&quot;/g, '"'));

describe('the scenes and what is in the one on Preview', () => {
  const html = columns(base);
  it('every scene is a button; the one on Preview is the pressed one, the one on Program says so', () => {
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*><span class="desk-row-name">Interview<\/span><span class="badge tone-info">Preview/);
    expect(html).toMatch(/<button[^>]*class="desk-row is-program"[^>]*aria-pressed="false"[^>]*><span class="desk-row-name">Wide<\/span><span class="badge tone-live">Program/);
  });
  it('one row of buttons for the chosen one, each naming what it moves', () => {
    expect(buttons(html)).toEqual(expect.arrayContaining(['Scene', 'Move "Interview" up', 'Move "Interview" down', 'Rename', 'Remove', 'Add…', 'Move "lower-third" forward (off)', 'Move "lower-third" back']));
  });
  it('what is in it: front first, with what it is, shown or not, and a camera that is offline', () => {
    expect(html.indexOf('lower-third')).toBeLessThan(html.indexOf('Stage camera'));
    expect(html).toContain('Camera · offline');
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"[^>]*aria-label="Show lower-third"/);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"[^>]*aria-label="Show Stage camera"/);
    expect(itemNote({ id: 1, name: 'x', kind: 'camera', type: 'Camera', shown: true, online: null })).toBe('Camera'); // not known: nothing is claimed
  });
  it('the scene on Program: it can\'t be removed, and a change is said to show at once', () => {
    const onAir = columns({ ...base, preview: 's1' });
    expect(buttons(onAir)).toContain('Remove (off)');
    expect(onAir).toContain('on Program: a change shows at once');
    expect(columns({ ...base, preview: 's1', changesWait: true })).not.toContain('a change shows at once');
  });
  it('the engine and a source\'s own name are nowhere, and no link to the full Switcher is hidden in a corner', () => {
    expect(html).not.toMatch(/CTD|_source/);
    expect(html).not.toMatch(/Advanced|href="\/obs/);
  });
});

describe('nothing there yet', () => {
  it('no scenes: one thing to do', () => {
    const html = columns({ ...base, scenes: [], program: null, preview: null, items: [], sound: [] });
    expect(html).toContain('No scenes yet');
    expect(buttons(html)).toEqual(['Cut (off)', 'Fade (off)', 'Swirl (off)', 'Scene', 'Make a scene']);
    expect(html).toContain('Choose a scene for Preview first.');
  });
  it('an empty scene: "Add a camera" on the screen and in the list; nothing waits for a camera', () => {
    const html = columns({ ...base, items: [] });
    expect(buttons(html).filter((b) => b === 'Add a camera')).toHaveLength(2);
    expect(html).toContain('This scene is empty');
    expect(html).not.toMatch(/waiting for/i);
  });
});

describe('Preview to Program', () => {
  it('Cut first, then Fade, then the others by their names', () => {
    const html = renderToStaticMarkup(<TransitionBar state={base} busy={null} onTake={noop} />);
    expect(buttons(html)).toEqual(['Cut', 'Fade', 'Swirl']);
    expect(html).toContain('Puts &quot;Interview&quot; on Program.');
  });
  it('one scene on both screens: they rest, and it is said why; not in the two-screen mode, where it is taken again', () => {
    const both = { ...base, preview: 's1' };
    expect(buttons(renderToStaticMarkup(<TransitionBar state={both} busy={null} onTake={noop} />))).toEqual(['Cut (off)', 'Fade (off)', 'Swirl (off)']);
    expect(whyNoTake(both)).toBe('This scene is on Program. Choose another one to prepare it here first.');
    expect(whyNoTake({ ...both, changesWait: true })).toBeNull();
  });
  it('while one is on its way none can be pressed', () => {
    expect(buttons(renderToStaticMarkup(<TransitionBar state={base} busy="take-Fade" onTake={noop} />))).toEqual(['Cut (off)', 'Fade (off)', 'Swirl (off)']);
  });
});

describe('sound', () => {
  it('a level in words, and how much of the meter is filled', () => {
    expect([levelText(-6), levelText(0), levelText(3.24), levelText(-60), levelText(-100)]).toEqual(['−6 dB', '0 dB', '+3.2 dB', 'Silent', 'Silent']);
    expect([meterFill(undefined), meterFill(-60), meterFill(-30), meterFill(0), meterFill(4)]).toEqual([0, 0, 0.5, 1, 1]);
  });
  it('a row: the mute says whether it is pressed, the slider says its level, a muted one shows no meter', () => {
    const on = renderToStaticMarkup(<SoundRow sound={base.sound[0]!} level={-30} onChange={async () => undefined} />);
    expect(on).toMatch(/<button[^>]*aria-pressed="false"[^>]*aria-label="Mute Stage camera"/);
    expect(on).toMatch(/type="range"[^>]*aria-label="Level of Stage camera"[^>]*aria-valuetext="−6 dB"/);
    expect(on).toContain('inset(0 50.0% 0 0)');
    const muted = renderToStaticMarkup(<SoundRow sound={base.sound[1]!} level={-1} onChange={async () => undefined} />);
    expect(muted).toContain('aria-pressed="true"');
    expect(muted).toContain('inset(0 100.0% 0 0)');
  });
});

describe('"+ Add…"', () => {
  const sources: DeskSources = { cameras: [{ slot: 'aaaaaaaaaa', name: 'Stage camera', online: true }, { slot: 'bbbbbbbbbb', name: 'Phone', online: false }], media: [{ id: 'm1', name: 'Song', type: 'audio' }] };
  const view = (over: Partial<AddListViewProps>) => renderToStaticMarkup(<AddListView tab="camera" onTab={noop} onAir={null} sources={sources} sourcesError={null} overlays={[]} overlaysError={null} busy={null} error={null} onAdd={noop} {...over} />);
  it('four kinds; cameras by the name they were given, with their state', () => {
    const html = view({});
    expect(buttons(html)).toEqual(['Camera', 'Overlay', 'Media', 'Other', 'Add Stage camera', 'Add Phone']);
    expect(html).toMatch(/Phone<\/span><span class="badge tone-neutral">.*?Offline/);
    expect(html).not.toContain('aaaaaaaaaa');
  });
  it('nothing of a kind yet: where it is made', () => {
    expect(view({ sources: { cameras: [], media: [] } })).toContain('No cameras yet.');
    expect(view({ tab: 'overlay' })).toContain('href="/studio/#/templates"');
    expect(view({ tab: 'media', sources: { cameras: [], media: [] } })).toContain('No media yet.');
  });
  it('media says what it is; other has a page, a text and a colour', () => {
    expect(view({ tab: 'media' })).toContain('Music');
    expect(buttons(view({ tab: 'other' })).slice(4)).toEqual(['Add web page', 'Add text', 'Add colour']);
  });
  it('the scene is on Program: said before anything is added', () => {
    expect(view({ onAir: 'Wide' })).toContain('“Wide” is on Program: what you add is seen at once.');
  });
  it('an address typed without its beginning', () => {
    expect([typedAddress(' www.example.com/a '), typedAddress('example.com:8080'), typedAddress('http://example.com'), typedAddress('')]).toEqual(['https://www.example.com/a', 'https://example.com:8080', 'http://example.com', '']);
  });
});

describe('video can\'t be worked', () => {
  const health: ServerObsHealth = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 20, skippedFrames: 0, at: '2026-12-16T00:00:05.000Z' };
  const running: ServerObsStatus = { enabled: true, forced: false, setting: true, state: 'running', restarts: 0, crashes: 0, problem: null, since: '2026-12-16T00:00:00.000Z', health, profileId: 'default' };
  const NOW = Date.parse(running.since) + 60_000;
  const view = (over: Partial<ServerObsStatus>, isAdmin = true, error: string | null = null) => {
    const snap = { data: { ...running, ...over }, available: true, error: null, loading: false };
    return renderToStaticMarkup(<DeskVideoNotice wait={switcherWait(snap, NOW)} snap={snap} error={error} isAdmin={isAdmin} fedStatus={null} onRestart={noop} now={NOW} />);
  };
  it('starting: wait, nothing is wrong', () => {
    const html = view({ state: 'starting', health: null });
    expect(html).toContain('Video is starting');
    expect(html).toContain('Your scenes show here by themselves');
    expect(html).not.toContain('role="alert"');
  });
  it('not answering and not running: an alert; Restart video for an admin, who to ask for an operator', () => {
    expect(view({ health: null })).toContain('Video is not answering');
    const down = { state: 'stopped', health: null, problem: 'stopped by an administrator; start video to run it again' } as const;
    expect(view(down)).toContain('Video is not running');
    expect(buttons(view(down))).toEqual(['Restart video']);
    expect(buttons(view(down, false))).toEqual([]);
    expect(view(down, false)).toContain('An administrator can restart video.');
  });
  it('switched off: why, and nothing to restart', () => {
    const off = view({ enabled: false, setting: false, state: 'disabled', health: null });
    expect(off).toContain('Video is switched off');
    expect(buttons(off)).toEqual([]);
  });
  it('it runs, and the scenes can\'t be read yet: what Relay says', () => {
    expect(view({}, true, 'Video is starting. Try again in a moment.')).toContain('Video is starting. Try again in a moment.');
  });
  it('on a phone the last tab stays: the chat and the destinations work without video (on a wide window they are the dock\'s)', () => {
    const html = columns(null, { phone: true, notice: <p>the notice</p> });
    expect(html).toContain('the notice');
    expect(html).toContain('data-testid="desk-side"');
    expect(html).not.toContain('desk-left');
  });
});

describe('on a phone', () => {
  const html = columns(base, { phone: true });
  it('three tabs under the screens; the others are hidden, not gone', () => {
    expect([...html.slice(0, html.indexOf('role="tabpanel"')).matchAll(/role="tab"[^>]*aria-selected="(\w+)"[^>]*>([^<]*)/g)].map((m) => [m[2], m[1]])).toEqual([['Scenes', 'true'], ['Sound', 'false'], ['Overlays, chat', 'false']]);
    expect(html).toMatch(/class="desk-right"[^>]*role="tabpanel"[^>]*hidden=""/);
    expect(html).toMatch(/class="desk-sound-area desk-panel"[^>]*role="tabpanel"[^>]*hidden=""/);
    expect(html.indexOf('desk-screens-area')).toBeLessThan(html.indexOf('role="tablist"'));
  });
});

describe('the row on top', () => {
  it('is the dashboard\'s: Test mode, Go live and Record; auto go-live stays on the status page', () => {
    const bar = renderToStaticMarkup(<AuthProvider><LiveProvider><StatusCard session={session} bar /></LiveProvider></AuthProvider>);
    expect(bar).toContain('is-bar');
    expect(bar).toContain('Go live');
    expect(bar).toContain('data-testid="record-control"');
    expect(bar).toContain('Test mode');
    expect(bar).not.toContain('Auto go-live');
    const card = renderToStaticMarkup(<AuthProvider><LiveProvider><StatusCard session={session} /></LiveProvider></AuthProvider>);
    expect(card).toContain('Auto go-live');
    expect(card).not.toContain('is-bar');
    expect(card).not.toContain('record-control'); // not the profile the Switcher feeds
  });
});

describe('which answer is shown', () => {
  it('a read that was on its way when something was changed is dropped, and so is an older change that answers late', () => {
    const order = new DeskOrder();
    const early = order.read();
    const first = order.change();
    const during = order.read();
    const second = order.change();
    expect(early()).toBe(false);
    expect(second.done()).toBe(true);
    expect(first.done()).toBe(false);
    expect(during()).toBe(false);
    expect(order.read()()).toBe(true);
  });
});

describe('the full Switcher and the simple view', () => {
  it('two buttons, the chosen one pressed', () => {
    const html = renderToStaticMarkup(<DeskViewSwitch view="full" onView={noop} />);
    expect([...html.matchAll(/aria-pressed="(\w+)"[^>]*>([^<]*)/g)].map((m) => [m[2], m[1]])).toEqual([[`Full ${SWITCHER}`, 'true'], ['Simple view', 'false']]);
  });
  it('the frame asks for the page without its header, has a name, and says it is opening', () => {
    const html = renderToStaticMarkup(<DeskSwitcher />);
    expect(html).toMatch(new RegExp(`<iframe[^>]*src="/obs/\\?embed=1"[^>]*title="${SWITCHER}"`));
    expect(html).toContain(`Opening ${SWITCHER}…`);
  });
  it('what the frame holds: the page, an answer that is none, or a page that can\'t be shown in it', () => {
    const at = 'https://relay.example.com';
    const holds = (URL: string, contentType = 'text/html') => frameHolds({ URL, contentType }, at);
    expect(holds(`${at}/obs/?embed=1`)).toBe('switcher');
    expect(holds(`${at}/obs/?embed=1`, 'application/json')).toBe('answer');
    expect(holds('about:blank')).toBe('nothing');
    expect([frameHolds(null, at), holds(`${at}/login`), holds('chrome-error://chromewebdata/'), holds('https://overlay.example.com/obs/')]).toEqual(['elsewhere', 'elsewhere', 'elsewhere', 'elsewhere']);
  });
  it('what leaves the frame: every page of Relay but the Switcher\'s own, and other sites', () => {
    const base = 'https://relay.example.com/obs/?embed=1';
    expect([leavesFrame('#mixer', base), leavesFrame('/obs/scenes', base), leavesFrame('blob:https://relay.example.com/1', base)]).toEqual([null, null, null]);
    expect(leavesFrame('/studio/#/overlays', base)).toBe('https://relay.example.com/studio/#/overlays');
    expect(leavesFrame('/obstacle', base)).toBe('https://relay.example.com/obstacle');
    expect(leavesFrame('https://overlay.example.com/obs/', base)).toBe('https://overlay.example.com/obs/');
  });
});

describe('the dock', () => {
  it('open: its content, and an edge that says how wide it is; closed: one button that says what is in it', () => {
    const at = (open: boolean) => inApp(<DeskDock open={open} width={300} onOpen={noop} onWidth={noop} />);
    expect(at(true)).toMatch(/role="separator"[^>]*aria-valuenow="300"[^>]*tabindex="0"/);
    expect(at(true)).toContain('data-testid="desk-side"');
    expect(at(false)).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="Overlays, chat, destinations and cameras"/);
    expect(at(false)).not.toMatch(/desk-side"|role="separator"/); // never opened: it asks the server for nothing
  });
});

describe('what is remembered for a person', () => {
  const store = (first: Record<string, string> = {}) => {
    const held = new Map(Object.entries(first));
    return { held, getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) };
  };
  it('each account has its own; nothing chosen is nothing remembered', () => {
    const s = store();
    storeDeskPrefs('u1', { view: 'simple', dockOpen: false, dockWidth: 340 }, s);
    expect(readDeskPrefs('u1', s)).toEqual({ view: 'simple', dockOpen: false, dockWidth: 340 });
    expect(readDeskPrefs('u2', s)).toEqual({});
  });
  it('what is read back is checked, and a storage that is blocked is no error', () => {
    expect(readDeskPrefs('u', store({ [`${DESK_STORAGE_PREFIX}u`]: '{"view":"x","phoneView":"full","dockOpen":"yes","dockWidth":9999}' }))).toEqual({ phoneView: 'full', dockWidth: DOCK_WIDTH.max });
    expect(readDeskPrefs('u', store({ [`${DESK_STORAGE_PREFIX}u`]: '{' }))).toEqual({});
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readDeskPrefs('u', blocked)).toEqual({});
    expect(() => storeDeskPrefs('u', { view: 'full' }, blocked)).not.toThrow();
    expect([clampDockWidth(1), clampDockWidth(300.4), clampDockWidth(9999)]).toEqual([DOCK_WIDTH.min, 300, DOCK_WIDTH.max]);
  });
});
