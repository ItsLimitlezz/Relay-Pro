import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DeskState } from '@shared/desk';
import type { GuestFeed, GuestFeedList } from '@shared/guest-feeds';
import type { Destination, DestinationState } from '@shared/types';
import type { VideoOverlay, VideoOverlaysResponse } from '@shared/video-overlays';
import { addCameraToScene } from './add-camera';
import { CamerasView } from './CamerasSection';
import { goingTo } from './going-to';
import { GoingToView } from './GoingToTab';
import { NewOverlayForm } from './NewOverlayDialog';
import { madeText, overlayRow, withOverlay } from './overlays';
import { OverlaysView, type OverlaysViewProps } from './OverlaysTab';

const html = (el: ReactElement) => renderToStaticMarkup(el);
const none = () => undefined;

const overlay = (name: string, over: Partial<VideoOverlay> = {}): VideoOverlay => ({ id: `id-${name}`, name, width: 1920, height: 1080, updatedAt: null, onProgram: 'absent', problem: null, ...over });
const list = (overlays: VideoOverlay[], over: Partial<VideoOverlaysResponse> = {}): VideoOverlaysResponse => ({ overlays, scene: 'Main', videoProblem: null, ...over });
const overlays = (over: Partial<OverlaysViewProps>) => html(<OverlaysView data={undefined} error={null} busy={null} failed={null} onAct={none} onNew={none} onReload={none} {...over} />);

describe('Overlays', () => {
  it('each overlay says whether it is on air, with one button for the other way and Edit', () => {
    const out = overlays({ data: list([overlay('lower-third', { onProgram: 'on-air' }), overlay('clock'), overlay('chat', { onProgram: 'hidden' })]) });
    expect(out).toContain('On air now: <strong>Main</strong>');
    expect(out.match(/>On air</g)).toHaveLength(1);
    expect(out).toContain('aria-label="Hide lower-third"');
    expect(out).toContain('aria-label="Show clock"');
    expect(out).toContain('aria-label="Show chat"');
    expect(out).toContain('href="/studio/#/overlays/clock"');
    expect(out).not.toContain(' disabled=""');
  });

  it('one that cannot draw says why, and can be taken off air but not put on', () => {
    const problem = 'Its template is not installed.';
    expect(overlayRow({ onProgram: 'absent', problem })).toMatchObject({ badge: { label: "Can't draw" }, action: null, text: problem });
    expect(overlayRow({ onProgram: 'on-air', problem })).toMatchObject({ badge: { label: "Can't draw" }, action: 'hide', text: problem });
    const byHand = overlayRow({ onProgram: 'not-drawing', problem: null });
    expect(byHand).toMatchObject({ badge: { label: 'Added by hand' }, action: 'show', disabled: false });
    expect(byHand.text).toMatch(/may not draw here\. Show puts it in properly\.$/);
    expect(overlays({ data: list([overlay('old', { problem })]) })).toContain(problem);
  });

  it('video is not running: said once, and nothing can be shown until it is', () => {
    const out = overlays({ data: list([overlay('clock', { onProgram: null })], { scene: null, videoProblem: 'Video is not running.' }) });
    expect(out).toContain('Video is not running.');
    expect(out).toContain(' disabled=""');
    expect(out).not.toContain('On air now');
  });

  it('nothing yet, loading, a list that could not be read, and a click that was refused', () => {
    const empty = overlays({ data: list([]) });
    expect(empty).toContain('No overlays yet');
    expect(empty).toContain('Start one from a template');
    expect(empty).toContain('Overlay from a template');
    expect(overlays({})).toContain('Loading');
    const down = overlays({ error: "The Studio can't be reached." });
    expect(down).toContain('Couldn&#x27;t load the overlays. The Studio can&#x27;t be reached.');
    expect(down).toContain('Try again');
    // The last list stays on screen when a later read fails.
    expect(overlays({ data: list([overlay('clock')]), error: 'No connection.' })).toMatch(/may be out of date\. No connection\..*aria-label="Show clock"/);
    expect(overlays({ data: list([overlay('clock')]), failed: { id: 'id-clock', text: 'No scene is on air.' } })).toMatch(/role="alert">No scene is on air\./);
  });

  it('the click shows at once, and what a new overlay came to is said in words', () => {
    const next = withOverlay(list([overlay('clock'), overlay('chat')], { scene: 'Old' }), 'id-clock', 'on-air', 'Main')!;
    expect(next.scene).toBe('Main');
    expect(next.overlays.map((o) => o.onProgram)).toEqual(['on-air', 'absent']);
    expect(withOverlay(undefined, 'x', 'on-air', 'Main')).toBeUndefined();
    const made = { id: 'i', name: 'clock' };
    expect(madeText({ overlay: made, shown: { result: 'added', scene: 'Main', source: 'clock' }, problem: null })).toEqual({ ok: true, text: '"clock" is made, and on air in "Main".' });
    expect(madeText({ overlay: made, shown: null, problem: 'Video is not running.' })).toEqual({ ok: false, text: '"clock" is made, but it is not on air. Video is not running.' });
  });

  it('a new one: a template to choose, a name, and what will happen', () => {
    const templates = [
      { id: 'com.example.clock', name: 'Text clock', description: 'The time.', preview: '/studio/api/v1/x.png' },
      { id: 'com.example.chat', name: 'Chat', description: '', preview: null },
    ];
    const form = (over: { name?: string; scene?: string | null; error?: string | null }) =>
      html(<NewOverlayForm templates={templates} chosen="com.example.chat" onChoose={none} name="clock" onName={none} scene="Main" error={null} busy={false} onSubmit={none} onCancel={none} {...over} />);
    const out = form({});
    expect(out.match(/type="radio"/g)).toHaveLength(2);
    expect(out).toContain('src="/studio/api/v1/x.png"');
    expect(out).toContain('It goes on air in &quot;Main&quot; at once.');
    expect(form({ name: 'Lower third' })).toContain('It will be called &quot;lower-third&quot;');
    expect(form({ scene: null })).not.toContain('at once');
    expect(form({ error: 'That name is taken.' })).toContain('That name is taken.');
  });
});

const dest = (over: Partial<Destination> = {}): Destination => ({ id: 'd1', name: 'Main channel', platform: 'twitch', enabled: true, feed: 'landscape', options: {}, ...over }) as Destination;
const state = (over: Partial<DestinationState>): DestinationState => ({ destinationId: 'd1', phase: 'idle', message: null, ...over }) as DestinationState;

describe('Going to', () => {
  it('off, ready, live, and a problem in words', () => {
    expect(goingTo(dest({ enabled: false }), null, null)).toMatchObject({ label: 'Off', problem: false });
    expect(goingTo(dest(), null, null)).toMatchObject({ label: 'Ready', canRetry: false });
    expect(goingTo(dest(), state({ phase: 'live' }), null)).toMatchObject({ label: 'Live', tone: 'live' });
    expect(goingTo(dest(), state({ phase: 'error', message: 'The stream key was refused.' }), null)).toMatchObject({ label: 'Problem', text: 'The stream key was refused.', problem: true, canRetry: true });
    expect(goingTo(dest(), state({ phase: 'error' }), null).text).toBeTruthy();
  });

  it('test mode: what is skipped, and what makes the others not public', () => {
    const entry = (action: string) => ({ destinationId: 'd1', action, text: `text of ${action}` }) as never;
    expect(goingTo(dest(), null, entry('skip'))).toMatchObject({ label: 'Skipped', text: 'text of skip' });
    expect(goingTo(dest(), null, entry('external')).text).toBe('text of external');
    expect(goingTo(dest({ options: { bandwidthTest: true } as never }), null, null).extra?.label).toBe('Bandwidth test');
  });

  const view = (over: { destinations?: Destination[]; running?: boolean; isAdmin?: boolean }) =>
    html(<GoingToView destinations={[dest()]} error={null} onReload={none} states={[]} plan={null} running={false} isAdmin onUpdated={none} {...over} />);

  it('a switch for each, and Manage for who may', () => {
    const out = view({});
    expect(out).toContain('aria-label="Send the show to Main channel"');
    expect(out).toContain('leaves it out of the next show');
    expect(out).toContain('href="/destinations"');
    expect(view({ isAdmin: false })).not.toContain('href="/destinations"');
    // A switch turned off in a show ends it there: that is said, not found out.
    expect(view({ running: true })).toContain('starts or stops it there at once');
  });

  it('none yet: what to do next', () => {
    expect(view({ destinations: [] })).toContain('Add a destination');
    expect(view({ destinations: [], isAdmin: false })).toContain('Ask an admin');
  });
});

const feed = (over: Partial<GuestFeed>): GuestFeed => ({ slot: 'g1', name: 'Stage left', key: 'active', online: false, since: null, video: null, audio: null, bitrateKbps: null, bitrateWarning: false, problem: null, limitedAt: null, ...over }) as GuestFeed;
const feeds = (guestFeeds: GuestFeed[], maxSlots = 4): GuestFeedList => ({ profileId: 'default', maxSlots, maxViewers: 2, warnAboveKbps: 0, maxKbps: 0, guestFeeds });

describe('Cameras', () => {
  const view = (l: GuestFeedList | undefined, isAdmin = true, error: string | null = null, scenes = false) => html(<CamerasView profileId="default" isAdmin={isAdmin} scenes={scenes} list={l} error={error} onReload={none} />);

  it('each by the name the person gave it, with whether it is sending', () => {
    const out = view(feeds([feed({ slot: 'g1' }), feed({ slot: 'g2', name: 'Phone', online: true })]));
    expect(out).toContain('Stage left');
    expect(out).toContain('Offline');
    expect(out).toContain('Online');
    expect(out).toContain('aria-label="Copy ingest details of Phone"');
    expect(out).toContain('aria-label="Add a camera"');
    expect(out).not.toContain('g1');
    expect(out).toMatch(/<a href="\/status"[^>]*aria-label="Manage cameras"/);
  });

  it('Add to scene, for an operator too; not where the scenes are another profile\'s', () => {
    expect(view(feeds([feed({ key: 'revoked' })]), false, null, true)).toContain('aria-label="Add Stage left to the scene"');
    expect(view(feeds([feed({})]))).not.toContain('Add to scene');
  });

  it('it goes into the scene on Preview, or on Program while there is none on Preview, and what happened is said', async () => {
    const state = (over: Partial<DeskState>): DeskState => ({ scenes: [{ id: 's1', name: 'Wide' }, { id: 's2', name: 'Break' }], program: 's1', preview: 's2', items: [], transitions: [], sound: [], changesWait: false, ...over });
    const run = async (over: Partial<DeskState>, result: 'added' | 'already' = 'added') => {
      const add = vi.fn(async () => ({ result, name: 'Stage left', state: state({}) }));
      const { text } = await addCameraToScene({ slot: 'g1', name: 'Stage left' }, { state: async () => state(over), add });
      return [add.mock.calls, text];
    };
    expect(await run({})).toEqual([[['s2', { kind: 'camera', slot: 'g1' }]], '"Stage left" is in "Break".']);
    expect(await run({ preview: null })).toEqual([[['s1', { kind: 'camera', slot: 'g1' }]], '"Stage left" is in "Wide", which is on Program.']);
    expect(await run({}, 'already')).toEqual([expect.anything(), '"Stage left" was in "Break" already.']);
    await expect(run({ scenes: [], program: null, preview: null })).rejects.toThrow('There is no scene yet');
  });

  it('an operator sees them, and can neither add one nor copy its key', () => {
    const out = view(feeds([feed({})]), false);
    expect(out).toContain('Stage left');
    expect(out).not.toContain('<button');
  });

  it('none yet, the most there can be, turned off on this server, and not loaded', () => {
    expect(view(feeds([]))).toContain('No cameras yet. Add one');
    expect(view(feeds([]), false)).toContain('Ask an admin');
    expect(view(feeds([feed({})], 1))).toContain('takes at most 1 per profile');
    expect(view(feeds([], 0))).toBe('');
    expect(view(undefined)).toContain('Loading');
    expect(view(undefined, true, 'No connection.')).toContain('Couldn&#x27;t load the cameras. No connection.');
  });
});
