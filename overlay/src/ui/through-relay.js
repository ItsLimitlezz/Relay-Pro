// Through Relay Pro: the person signed in to Relay Pro and came here through it (managed mode, and
// the session says so). What Relay Pro's own pages do for the whole product (people, API tokens,
// who can reach it, the platform accounts) is then not offered here a second time: the page says
// where it is. On the Studio's own port, the owner's break-glass sign-in there included, and in
// CTD Overlay on its own, this is false and every page is as it always was.
export const throughRelay = (session) => session?.managed === true && session?.via === 'relay';

// Relay Pro's Settings and Accounts pages are its admins': anyone else asks one of them.
export const opensRelaySettings = (session) => ['admin', 'owner'].includes(session?.user?.role);

// Relay Pro's own pages (relay/shared/shell.ts; a settings tab's id is the one in
// relay/web/src/pages/settings/settings-helpers.ts SETTINGS_TABS).
export const relaySettings = (tab) => `/settings?tab=${encodeURIComponent(tab)}`;
export const RELAY_ACCOUNTS = '/accounts';
