// The page frame from the first paint (Relay Pro §9, one interface). Going between Relay's pages
// and the Studio's (/studio/) is a full page load, and on each one the frame vanished until the
// session had been read. So who the frame was last drawn for is remembered in this browser, and
// while the session is being read the frame is drawn for them at once (App.tsx): the header with
// its menu, the page loading inside it. The session's answer then takes its place, so a menu that
// isn't this person's is on screen no longer than that answer takes; the pages behind it check
// who asks, as they always did.
//
// Nothing here is secret: a username and a role, which Relay's own pages show. It is dropped when
// the person signs out, and when the session turns out to be over.
//
// The bottom line of the frame (which build this is) is remembered the same way, so it is there
// from the first paint too and not a moment after the header: readBuild, storeBuild.
//
// The Studio does the same on its side (overlay/src/ui/pro-shell.js: recall, remember, forget),
// with two keys of this origin's storage that both halves know:
//   BRAND_STORAGE_KEY         the product whose frame is drawn here ("Relay Pro" or "Relay Max").
//                             Written here too, so the first Studio page opened already holds the
//                             frame's place under the product's name. Nobody's own: it stays.
//   STUDIO_FRAME_STORAGE_KEY  the Studio's remembered frame for its last person. Signing out here
//                             drops it, as signing out there does.

import type { VersionResponse } from '@shared/api';
import type { Role } from '@shared/types';

/** localStorage key of who the frame was last drawn for: `{ v, id, username, role }`. */
export const PERSON_STORAGE_KEY = 'relaypro.who';
export const PERSON_VERSION = 1;
/** localStorage key of the build the frame's bottom line last named: `{ v, version, commit, buildDate, apiRevision }`. */
export const BUILD_STORAGE_KEY = 'relaypro.build';
/** As overlay/src/ui/pro-shell.js has them (BRAND_KEY, FRAME_KEY). */
export const BRAND_STORAGE_KEY = 'relaypro.brand';
export const STUDIO_FRAME_STORAGE_KEY = 'skp.pro.frame';

/** Who the frame is drawn for while the session is being read. */
export interface RememberedPerson {
  id: string;
  username: string;
  role: Role;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked storage throws on access
  }
}

/**
 * Who the frame was last drawn for in this browser, or null (nobody, blocked storage, anything
 * that isn't what storePerson wrote: what is read back is checked like any other input).
 */
export function readPerson(storage: StorageLike | null = browserStorage()): RememberedPerson | null {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(PERSON_STORAGE_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return null;
  const { v, id, username, role } = kept as Record<string, unknown>;
  if (v !== PERSON_VERSION) return null;
  if (typeof id !== 'string' || !id || id.length > 100) return null;
  if (typeof username !== 'string' || !username.trim() || username.length > 64) return null;
  if (role !== 'admin' && role !== 'operator') return null;
  return { id, username, role };
}

/** The signed-in person, for the next page load; and the product, for the Studio's first paint. */
export function storePerson(user: RememberedPerson, brand: string, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(PERSON_STORAGE_KEY, JSON.stringify({ v: PERSON_VERSION, id: user.id, username: user.username, role: user.role }));
    storage?.setItem(BRAND_STORAGE_KEY, brand);
  } catch {
    /* blocked or full storage: the frame is drawn when the session has been read, as before */
  }
}

/**
 * The build the bottom line last named in this browser, or null. Checked like any other input: a
 * commit is hex digits and nothing else (the line links to it), a date is one that can be read.
 */
export function readBuild(storage: StorageLike | null = browserStorage()): VersionResponse | null {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(BUILD_STORAGE_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || raw.length > 500) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return null;
  const { v, version, commit, buildDate, apiRevision } = kept as Record<string, unknown>;
  if (v !== PERSON_VERSION) return null;
  if (typeof version !== 'string' || !/^[\w.+-]{1,40}$/.test(version)) return null;
  if (commit !== null && (typeof commit !== 'string' || !/^[0-9a-f]{4,40}$/.test(commit))) return null;
  if (buildDate !== null && (typeof buildDate !== 'string' || buildDate.length > 40 || !Number.isFinite(Date.parse(buildDate)))) return null;
  if (typeof apiRevision !== 'string' || !/^[\w.]{1,12}$/.test(apiRevision)) return null;
  return { version, commit, buildDate, apiRevision };
}

/** The build the server answered with, for the next page load's bottom line. */
export function storeBuild(build: VersionResponse, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(BUILD_STORAGE_KEY, JSON.stringify({ v: PERSON_VERSION, version: build.version, commit: build.commit, buildDate: build.buildDate, apiRevision: build.apiRevision }));
  } catch {
    /* blocked or full storage: the line is drawn when the server has answered, as before */
  }
}

/** Signed out, or the session is over: nobody's frame is drawn on the next page load, here or in the Studio. */
export function forgetPerson(storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.removeItem(PERSON_STORAGE_KEY);
    storage?.removeItem(BUILD_STORAGE_KEY); // which build runs here is for someone signed in
    storage?.removeItem(STUDIO_FRAME_STORAGE_KEY);
  } catch {
    /* blocked storage: nothing was remembered */
  }
}
