// Which product this server is (shared/shell.ts Edition): Relay Pro, or Relay Max with the video
// engine inside it. Decided once, at start, from RELAY_EDITION (config.ts); the Relay Max image
// sets it. Everything of the video engine (its supervisor, its routes, its menu item, its
// settings) exists only in Relay Max: ask here, never the environment.

import { productName, type Edition } from '../../shared/shell.js';
import type { AppConfig } from './config.js';

type HasEdition = Pick<AppConfig, 'edition'> | null | undefined;

/** A config that says nothing, or none at all (hand-built in tests), is Relay Pro. */
export function editionOf(config: HasEdition): Edition {
  return config?.edition === 'max' ? 'max' : 'pro';
}

export function isMax(config: HasEdition): boolean {
  return editionOf(config) === 'max';
}

/** "Relay Pro" or "Relay Max", for pages the server writes itself. */
export function brandOf(config: HasEdition): string {
  return productName(editionOf(config));
}
