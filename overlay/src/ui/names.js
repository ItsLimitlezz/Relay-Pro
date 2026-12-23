// The product names a person reads in the admin UI's own words. On its own the admin UI is CTD
// Overlay, fed by CTD Relay. Under Relay Pro's header (app.js sets it with the header) the two are
// one product, Relay Pro, and the page says so too: "REC starts when Relay Pro goes live".
// Names that are data stay as they are: a connection's name, a connector's, another app's own
// labels. The server writes those, and names the product in them itself when Relay runs it
// (src/product.js: the built-in connection is "Relay Max (built in)" in Relay Max, and its
// connector is the product, never "CTD Relay").
//
// The one product has two editions with their own names, Relay Pro and Relay Max. Which one this
// is comes with the header (the shell answer's "brand": pro-shell.js); until it is known, and at
// the Studio's own address, it is Relay Pro.
//
// In Relay Max the picture is put together on the server, by the OBS inside it, and no OBS on a
// person's own computer is part of it. Relay sends its word for that page with the header's answer
// ("words.switcher", Relay Max only: "OBS", written once, in Relay). switcherName() is that word, or
// null in Relay Pro and on its own: a sentence that needs "the CTD OBS plugin" asks it, and in Relay
// Max says "OBS", with no plugin. It is a name: "in OBS", never "the OBS".
let relayPro = false;
let product = 'Relay Pro';
let switcher = null;
export const setRelayPro = (on, brand, words) => {
  relayPro = Boolean(on);
  const name = typeof brand === 'string' ? brand.trim() : '';
  product = relayPro && name ? name : 'Relay Pro';
  const word = typeof words?.switcher === 'string' ? words.switcher.trim() : '';
  switcher = relayPro && word ? word : null;
};
// Relay Max's word for the page where the picture is put together; null when this is not Relay Max.
export const switcherName = () => switcher;
// What shows the overlays, in a page's own words: OBS. On its own and in Relay Pro that is the one on
// a person's own computer, in Relay Max the one inside it (by the word Relay sent).
// "paste it into OBS", "OBS shows nothing", "OBS scenes".
export const obsName = () => switcher || 'OBS';
// The same at the start of a sentence, and before a noun or as a label.
export const obsNameCap = obsName;
export const obsWord = obsName;
// With its article: "an OBS source".
export const anObsWord = () => `an ${obsName()}`;
// Where an overlay's link goes: "an OBS browser source"; in Relay Max "a browser source in OBS".
export const obsBrowserSource = () => (switcher ? `a browser source in ${switcher}` : 'an OBS browser source');
// The name this app has by default (an installation's name left empty, who made the templates
// that come with it): CTD Overlay on its own, and the product's under its header.
export const ownName = () => (relayPro ? product : 'CTD Overlay');
// What reads the overlays' list and roles: "the CTD OBS plugin", or OBS itself.
export const obsPlugin = () => switcher || 'the CTD OBS plugin';
// A program on another computer that shows an overlay by its link: an OBS. Relay Max says "a video
// program": there "OBS" is always the one inside it.
export const farProgram = () => (switcher ? 'a video program' : 'OBS');
export const farBrowserSource = () => (switcher ? 'a browser source' : 'an OBS browser source');
// An address to type as an example. Relay Max shows one that is nobody's (RFC 5737).
export const exampleAddress = () => (switcher ? '198.51.100.20' : '192.168.1.20');
export const exampleRange = () => (switcher ? '198.51.100.0/24' : '192.168.1.0/24');

// Words that come from somewhere else (a template's description, a setting's help, an answer of
// this server) are written once, for every edition, and may name the CTD OBS plugin, an OBS of the
// person's own or the two apps Relay Max is made of. In Relay Max they are read with its own words;
// anywhere else they are left as they are.
// References to this project's specification, "(04 §4.12, H6)", are for its makers: left out.
const SPEC = String.raw`(?:\d\d §[\d.]+|[A-Z]\d{1,2})`;
const WORDS = [
  [new RegExp(String.raw`\s*\(${SPEC}(?:,\s*${SPEC})*\)`, 'g'), () => ''],
  [/\bthe computer running OBS\b/g, () => 'this server'],
  [/\b([Tt])he OBS browser source/g, (_, t) => `${t}he browser source`],
  [/\bSeveral OBS\b/g, () => 'Several profiles'],
  [/\bwhose OBS\b/g, () => 'whose scenes'],
  [/\b(?:[Tt]he )?(?:CTD )?OBS(?: plug-?in)?\b/g, () => switcher],
  [/\bCTD (?:Relay|Overlay)\b|\bRelay Pro\b/g, () => product],
  [/\bthe Studio\b/g, () => 'the overlay pages'],
  [/\(192\.168\.1\.20, 192\.168\.1\.0\/24/g, () => `(${exampleAddress()}, ${exampleRange()}`],
];
export const inMaxWords = (text) => (switcher && typeof text === 'string' ? WORDS.reduce((said, [re, as]) => said.replace(re, as), text) : text);
// The product the Studio is built into: "Relay Pro" or "Relay Max".
export const productName = () => product;
// The app the streams and their profiles are in.
export const relayName = () => (relayPro ? product : 'CTD Relay');
// This app.
export const overlayName = () => (relayPro ? product : 'CTD Overlay');
// Whether the two are one product now: Relay's header is the one shown. What a page only does to
// look and read as a page of that product (dom.js: a page's one-line intro, an empty list's icon
// and card, a dialog's ✕) asks this; on the Studio's own port and in CTD Overlay on its own it is
// false and they are as they always were.
export const inRelayPro = () => relayPro;
// The overlay half in a sentence of its own: "this platform" and "the platform" on its own, the
// product's name under its header ("anyone who can reach Relay Pro").
export const thisPlatform = () => (relayPro ? product : 'this platform');
export const thePlatform = () => (relayPro ? product : 'the platform');
// Where this UI's own settings are, in a sentence ("Connect GitHub in Settings → Overlays"). Under
// Relay Pro's header there is one Settings page, and they are its Overlays tab
// (relay/shared/shell.ts STUDIO_SETTINGS_LINKS).
export const settingsName = () => (relayPro ? 'Settings → Overlays' : 'Settings');
// A connection's name as a person reads it. The one built in is the product's link to its own
// streams, so under its header it is that, never the product listed as something it connects to:
// "Relay Pro (built in)" is "Your streams", and "Relay Pro (built in) · DPRTMNT" is "DPRTMNT".
export const connectionName = (name) => {
  if (!relayPro || typeof name !== 'string') return name;
  const own = `${product} (built in)`;
  if (name === own) return 'Your streams';
  return name.startsWith(`${own} · `) ? name.slice(own.length + 3) : name;
};
