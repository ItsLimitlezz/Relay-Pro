// Relay Max: the settings a new overlay starts with when it goes on air the moment it is made (the
// first-start guide, "Overlay from a template" in the Studio).
//
// A template's own settings are for somebody who fills them in before showing it: the clock counts
// down to a time nobody has set yet, so there is nothing on it. Put on air like that it would be an
// overlay that is there and can't be seen. It starts as the time of day where the person is
// instead. The template keeps its own settings for the overlay pages, where they are filled in first.

const CLOCK = 'com.ctd.text-clock';

/** A time zone by a name both this server and the template's setting take, else null. */
function knownZone(name: string | undefined): string | null {
  if (!name || !/^[A-Za-z0-9_+/-]{1,64}$/.test(name)) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}

/**
 * What a new overlay from `template` starts with; {}: the template's own settings. `timeZone` is the
 * one of the browser it is made in ("America/New_York"); one that isn't known is left out, and the
 * clock then shows this server's time.
 */
export function startSettings(template: string, timeZone?: string): Record<string, unknown> {
  if (template !== CLOCK) return {};
  const timezone = knownZone(timeZone);
  return { mode: 'time', ...(timezone ? { timezone } : {}) };
}
