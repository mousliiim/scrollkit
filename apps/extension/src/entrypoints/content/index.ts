/**
 * ISOLATED-world content script of x.com. Starts at document_start to receive the observer's first
 * messages, mounts the player once the DOM is ready, and doubles as the search and bookmark helper
 * when loaded in a tab opened by the service worker.
 */
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startContentScript } from '../../content/main';

export default defineContentScript({
  matches: ['https://x.com/*'],
  runAt: 'document_start',
  noScriptStartedPostMessage: true,
  main() {
    startContentScript();
  },
});
