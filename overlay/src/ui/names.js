// The product names a person reads in the admin UI's own words. On its own the admin UI is CTD
// Overlay, fed by CTD Relay. Under Relay Pro's header (app.js sets it with the header) the two are
// one product, Relay Pro, and the page says so too: "REC starts when Relay Pro goes live".
// Names that are data stay as they are: a connection's name (the built-in one is made as "Relay
// Pro (built in)": connectors/builtin-relay.js), a connector's ("CTD Relay" is still what a
// connection to another Relay server connects to), another app's own labels.
//
// The one product has two editions with their own names, Relay Pro and Relay Max. Which one this
// is comes with the header (the shell answer's "brand": pro-shell.js); until it is known, and at
// the Studio's own address, it is Relay Pro.
//
// In Relay Max the picture is put together on the server, in a page Relay calls by one word (the
// Switcher), and no OBS on a person's own computer is part of it. Relay sends that word with the
// header's answer ("words.switcher", Relay Max only: it is written once, in Relay). switcherName()
// is that word, or null in Relay Pro and on its own: a sentence about "the CTD OBS plugin" asks it
// and says "the Switcher" instead when there is one.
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
// This UI's own Settings page. Under Relay Pro's header "Settings" is Relay Pro's page, and this
// one is what the link to it there calls it (relay/shared/shell.ts STUDIO_SETTINGS_LINKS).
export const settingsName = () => (relayPro ? 'Overlay settings' : 'Settings');
