// What the Studio's "Going to" list says about one destination: the dashboard's rules, in fewer words.

import type { Destination, DestinationPhase, DestinationState } from '@shared/types';
import { BANDWIDTH_TEST_TITLE, blockedLabel } from '../../../pages/DashboardPage';
import type { TestModeEntry } from '../../../pages/dashboard-helpers';
import { TEST_MODE_BADGE } from '../../../pages/dashboard-helpers';
import { phaseMeta } from '../../PhaseBadge';
import type { Tone } from '../../utils';

export interface GoingTo {
  label: string;
  tone: Tone;
  pulse: boolean;
  /** What is wrong, or what test mode does here, in words. */
  text: string | null;
  /** `text` is a problem. */
  problem: boolean;
  /** A second badge: what makes this one not public. */
  extra: { label: string; tone: Tone; title?: string } | null;
  canRetry: boolean;
}

/**
 * `testMode`: what test mode does to it (enabled destinations, while it is on), else null.
 * Off: left out of the next show. Ready: in it, and nothing is being sent.
 */
export function goingTo(dest: Pick<Destination, 'platform' | 'enabled' | 'options'>, state: DestinationState | null, testMode: TestModeEntry | null): GoingTo {
  const phase: DestinationPhase = state?.phase ?? (dest.enabled ? 'idle' : 'disabled');
  const blocked = phase === 'waiting-for-feed' ? (state?.blocked ?? null) : null;
  const skipped = dest.enabled && testMode?.action === 'skip' && (phase === 'idle' || phase === 'disabled');
  const test = dest.enabled && testMode && !skipped ? testMode : null;
  const message = state?.message?.trim() || null;
  const canRetry = phase === 'error' || phase === 'retrying';
  const failing = canRetry || blocked !== null;

  let extra: GoingTo['extra'] = null;
  if (test && test.action !== 'unknown') extra = { ...TEST_MODE_BADGE[test.action], title: test.text };
  else if (!testMode && dest.enabled && dest.platform === 'twitch' && dest.options.bandwidthTest === true) extra = { label: 'Bandwidth test', tone: 'warn', title: BANDWIDTH_TEST_TITLE };

  // Whatever makes test mode not private, or unsure, is said, not only hinted at.
  const testText = test && (test.action === 'external' || test.action === 'depends') ? test.text : null;
  const base = { extra, canRetry, pulse: false, problem: failing, text: message ?? testText };
  if (skipped) return { ...base, label: 'Skipped', tone: 'neutral', text: message ?? testMode!.text };
  if (blocked) return { ...base, label: blockedLabel(blocked), tone: 'danger' };
  if (!dest.enabled && (phase === 'disabled' || phase === 'idle')) return { ...base, label: 'Off', tone: 'neutral' };
  if (phase === 'idle' || phase === 'disabled') return { ...base, label: 'Ready', tone: 'success' };
  if (phase === 'error') return { ...base, label: 'Problem', tone: 'danger', text: message ?? 'It stopped, and the platform gave no reason.' };
  const meta = phaseMeta(phase);
  return { ...base, label: meta.label, tone: meta.tone, pulse: meta.pulse };
}
