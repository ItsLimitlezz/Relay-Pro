// The two words Relay Max has for its video engine (docs/relay-pro/ONE-APP.md, rule 2). The page
// where the picture is put together is OBS, because OBS is what is inside Relay Max, and in messages
// the engine is "video" ("Video is starting", "Restart video"). Its own name, CTD OBS, is never read.
// Each word is written here once. It is a name, so it takes no article: "in OBS", never "the OBS".
//
// Relay Pro never shows these: it has no engine. What Relay Pro says about an OBS on the
// customer's own computer keeps its words. In Relay Max a program on another computer is "a video
// program", so "OBS" always means the one inside: write it with SWITCHER, never by hand
// (relay/scripts/max-words.test.ts checks it).

/** The page at /obs/, and what feeds a profile's inputs. (Until 2026-12-23 it was "the Switcher": the names in the code are from then.) */
export const SWITCHER = 'OBS';
/** The engine inside a sentence: "Restart video", "video is sent all the time". */
export const VIDEO = 'video';
/** The same at the start of a sentence or as a title: "Video is starting". */
export const VIDEO_CAP = `${VIDEO.charAt(0).toUpperCase()}${VIDEO.slice(1)}`;

// A few of Relay Pro's own messages name the OBS on the customer's computer ("In CTD OBS: Relay
// dock → Send stream…"). They are written deep inside code that both products run, so which
// product this is is said here once at start (the server: main.ts; the web UI: web/src/edition.ts)
// and those messages ask. It decides words only, never what the server does.
let relayMax = false;
export function wordsFor(edition: 'pro' | 'max'): void {
  relayMax = edition === 'max';
}
/** Whether messages are written for Relay Max. False until said otherwise: Relay Pro's words. */
export function wordsAreMax(): boolean {
  return relayMax;
}
