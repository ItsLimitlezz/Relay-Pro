// The product's name in the words this server writes itself: an answer's message, a connector's
// name and guide, a line of the log.
//
// On its own this is CTD Overlay, fed by CTD Relay. Run by Relay (docs/relay-pro/STUDIO.md) the
// two are one product with two editions, Relay Pro and Relay Max, and this server can't tell which:
// Relay says so when it starts it, in SKP_PRODUCT_NAME (config.js checks it: short plain text, and
// only taken together with Relay's own variables). Without it every word is what it was before
// there was a second edition: "Relay Pro" where a sentence is about being run by Relay, "CTD
// Relay" and "CTD Overlay" elsewhere.
//
// Words only. Nothing is decided by the name: no id, scope, stored value or behaviour follows it.
// It is set once, when the platform's data is opened (app.js openData), before the connectors are
// registered; a process runs one platform, so one name. (Tests that open several in one process
// get the name of the one opened last.)
let name = null;

export function setProductName(value) {
  name = typeof value === 'string' && value.trim() ? value.trim() : null;
}
/** The product this server is a part of, in a sentence about being run by Relay: "sign in to Relay Max". */
export const productName = () => name || 'Relay Pro';
/** The app the streams and their profiles are in: the product itself when Relay runs this, else CTD Relay. */
export const relayName = () => name || 'CTD Relay';
/** This app, as another app is told about it: the product itself when Relay runs this, else CTD Overlay. */
export const overlayName = () => name || 'CTD Overlay';
/** Whether Relay said which product this is. */
export const productNamed = () => name !== null;
