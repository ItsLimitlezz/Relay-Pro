// Which product this server is, for the web UI: Relay Pro or Relay Max (shared/shell.ts Edition).
// The server writes it into the page it serves (a <meta name="relay-edition"> tag), so it is known
// before anyone has signed in: the sign-in page and the tab title already carry the right name.
// A page without the tag (the development server, a test) is Relay Pro.
//
// Everything of the video engine (the menu item, the dashboard card, its settings) is drawn only
// when IS_MAX is true. Ask here, never the engine's own API: in Relay Pro that API does not exist.

import { EDITION_META, editionOf, productName, type Edition } from '@shared/shell';
import { wordsFor } from '@shared/words';

function readEdition(): Edition {
  if (typeof document === 'undefined') return 'pro';
  return editionOf(document.querySelector(`meta[name="${EDITION_META}"]`)?.getAttribute('content'));
}

export const EDITION: Edition = readEdition();
// Messages written in code both products share ask this (shared/words.ts).
wordsFor(EDITION);
export const IS_MAX = EDITION === 'max';
// The styles ask as well (styles.css: Relay Max's header is one row on a wide window). On the root,
// because the header's height is a token of the whole page; before the first render, so nothing moves.
if (IS_MAX) document.documentElement.dataset.edition = 'max';
/** The product's name wherever a person sees one: "Relay Pro" or "Relay Max". */
export const PRODUCT_NAME = productName(EDITION);
