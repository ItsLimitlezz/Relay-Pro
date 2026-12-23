// Relay Max: whether this server shows the first-start guide (http/routes/system-first-start.ts) by
// itself. Only one whose one-time setup was completed on a build that has the guide does.
//
// It is written down once and never worked out again:
//   - setup.ts writes `new` as it makes the first admin account;
//   - a start that finds an account and no answer writes `done`: the server was set up before.
// After that only a person changes it, by finishing or skipping the guide. No answer means no guide.
// Relay Pro writes nothing.

import type { AppConfig } from './config.js';
import { isMax } from './edition.js';
import type { Repos } from './services.js';

/** Settings key: `{ state, overlay? }`. */
export const FIRST_START_SETTING = 'relayMax.firstStart';

/** At every start, before a request is answered. */
export function decideFirstStart(config: AppConfig, repos: Repos): void {
  if (!isMax(config) || repos.users.count() === 0) return;
  if (repos.settings.get<unknown>(FIRST_START_SETTING, null) === null) repos.settings.set(FIRST_START_SETTING, { state: 'done' });
}

/** Just before setup makes the first account: a stop between the two leaves setup to be done again. */
export function firstStartForNewServer(config: AppConfig, repos: Repos): void {
  if (isMax(config)) repos.settings.set(FIRST_START_SETTING, { state: 'new' });
}
