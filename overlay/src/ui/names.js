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
let relayPro = false;
let product = 'Relay Pro';
export const setRelayPro = (on, brand) => {
  relayPro = Boolean(on);
  const name = typeof brand === 'string' ? brand.trim() : '';
  product = relayPro && name ? name : 'Relay Pro';
};
// The product the Studio is built into: "Relay Pro" or "Relay Max".
export const productName = () => product;
// The app the streams and their profiles are in.
export const relayName = () => (relayPro ? product : 'CTD Relay');
// This app.
export const overlayName = () => (relayPro ? product : 'CTD Overlay');
