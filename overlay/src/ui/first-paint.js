// Before the first paint. A classic script in <head>: it runs as the page is read, before anything
// is drawn, where app.js (a module) may run after the browser has drawn the page once.
//
// Opened through Relay Pro before, in this browser (pro-shell.js: recall(); the product's name is
// remembered under BRAND_KEY, by this app and by Relay's web UI)? Then the page is Relay Pro's from
// its first paint: Relay's faces and its Night or Paper (data-header), the frame's place held so
// nothing moves when app.js draws the header there (data-frame, and data-edition for Relay Max's
// one row; styles.css), and the product's name in the tab instead of "Loading…". app.js takes it
// from here, and takes it back if this turns out not to be Relay Pro after all.
//
// Only under a path (Relay Pro serves the Studio at /studio/): at "/", the Studio's own port,
// nothing is read and nothing changes. Nothing here is a person's: only which product this is.
(function () {
  try {
    if (location.pathname.replace(/\/[^/]*$/, '') === '') return;
    var brand = localStorage.getItem('relaypro.brand');
    if (brand !== 'Relay Pro' && brand !== 'Relay Max') return;
    var root = document.documentElement;
    root.setAttribute('data-header', 'pro');
    root.setAttribute('data-frame', 'held');
    if (brand === 'Relay Max') root.setAttribute('data-edition', 'max');
    document.title = brand;
    // The header's faces and its mark (styles.css, pro-shell.js: Relay's, at its origin's root), asked
    // for now instead of when the header is first drawn: there in the first frame, so its words
    // don't change face (and width) a moment later.
    var fonts = ['/fonts/ChakraPetch-Bold.woff2', '/fonts/SpaceMono-Regular.woff2', '/fonts/SpaceMono-Bold.woff2'];
    for (var i = 0; i < fonts.length; i += 1) ask(fonts[i], 'font', 'font/woff2');
    ask('/favicon.svg', 'image', 'image/svg+xml');
  } catch (e) { /* storage that can't be read: as on a first visit */ }

  function ask(href, as, type) {
    var link = document.createElement('link');
    link.rel = 'preload';
    link.as = as;
    link.type = type;
    if (as === 'font') link.crossOrigin = 'anonymous'; // as the stylesheet asks for a font, or it is asked for twice
    link.href = href;
    document.head.appendChild(link);
  }
})();
