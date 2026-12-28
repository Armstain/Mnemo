import { start } from './main';
import { background } from './worker';

// One bundle shares the authenticated journal and sync implementation between
// Chrome's service worker, Firefox's event page and the visible extension.
if (typeof document === 'undefined' || location.pathname === '/_generated_background_page.html') background();
else start();
