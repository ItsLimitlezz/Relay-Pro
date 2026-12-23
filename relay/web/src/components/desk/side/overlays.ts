// The Studio's Overlays tab: what a row says, and the list kept up to date.

import type { VideoOverlay, VideoOverlayCreateResponse, VideoOverlaysResponse } from '@shared/video-overlays';
import { api } from '../../../api';
import { useApi, usePageVisible, type ApiResource } from '../../../state/hooks';
import { usePoll } from '../../GuestRoutes';
import type { Tone } from '../../utils';

/** How often the list is read again while it is on screen: a change made elsewhere shows within this. */
export const OVERLAYS_POLL_MS = 3000;

export interface OverlayRowUi {
  badge: { label: string; tone: Tone; pulse: boolean } | null;
  /** What the row's button does; null: there is nothing to press. */
  action: 'show' | 'hide' | null;
  /** The button is there and can't be pressed (video can't be asked). */
  disabled: boolean;
  /** What is wrong, in words. */
  text: string | null;
}

/** It may well draw: Relay can't know. */
const BY_HAND = 'Somebody added it to this scene by hand, from its public address, and it may not draw here. Show puts it in properly.';

export function overlayRow(o: Pick<VideoOverlay, 'onProgram' | 'problem'>): OverlayRowUi {
  const onAir = o.onProgram === 'on-air';
  // It draws nothing wherever it is: it can be taken off air, not put on.
  if (o.problem) return { badge: { label: "Can't draw", tone: 'danger', pulse: false }, action: onAir ? 'hide' : null, disabled: false, text: o.problem };
  if (onAir) return { badge: { label: 'On air', tone: 'live', pulse: false }, action: 'hide', disabled: false, text: null };
  if (o.onProgram === 'not-drawing') return { badge: { label: 'Added by hand', tone: 'warn', pulse: false }, action: 'show', disabled: false, text: BY_HAND };
  return { badge: null, action: 'show', disabled: o.onProgram === null, text: null };
}

/** The list with one overlay's new state in it, until the next read says so too. */
export function withOverlay(list: VideoOverlaysResponse | undefined, id: string, onProgram: VideoOverlay['onProgram'], scene: string): VideoOverlaysResponse | undefined {
  if (!list) return list;
  return { ...list, scene, videoProblem: null, overlays: list.overlays.map((o) => (o.id === id ? { ...o, onProgram } : o)) };
}

/** What is said once an overlay was made from a template. */
export function madeText(made: VideoOverlayCreateResponse): { ok: boolean; text: string } {
  if (made.shown) return { ok: true, text: `"${made.overlay.name}" is made, and on air in "${made.shown.scene}".` };
  return { ok: false, text: `"${made.overlay.name}" is made, but it is not on air. ${made.problem ?? ''}`.trim() };
}

/** The overlay's own page in the overlay half. */
export const overlayPage = (name: string): string => `/studio/#/overlays/${encodeURIComponent(name)}`;

/** The overlays and where each is on air: read again every few seconds while the page is on screen. */
export function useVideoOverlays(): ApiResource<VideoOverlaysResponse> {
  const visible = usePageVisible();
  // Read at once when somebody comes back to the page.
  const list = useApi(() => api.videoOverlays(), [visible]);
  // Not while one is on its way: a slow answer would be dropped for the next, and none would arrive.
  usePoll(() => {
    if (visible && !list.loading) list.reload();
  }, OVERLAYS_POLL_MS);
  return list;
}
