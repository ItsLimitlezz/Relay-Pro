// The product names a person reads in the admin UI's own words. On its own the admin UI is CTD
// Overlay, fed by CTD Relay. Under Relay Pro's header (app.js sets it with the header) the two are
// one product, Relay Pro, and the page says so too: "REC starts when Relay Pro goes live".
// Names that are data stay as they are: a connection's name (the built-in one is made as "Relay
// Pro (built in)": connectors/builtin-relay.js), a connector's ("CTD Relay" is still what a
// connection to another Relay server connects to), another app's own labels.
let relayPro = false;
export const setRelayPro = (on) => { relayPro = Boolean(on); };
// The app the streams and their profiles are in.
export const relayName = () => (relayPro ? 'Relay Pro' : 'CTD Relay');
// This app.
export const overlayName = () => (relayPro ? 'Relay Pro' : 'CTD Overlay');
