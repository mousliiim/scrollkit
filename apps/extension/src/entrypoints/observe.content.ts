/**
 * MAIN-world observer, injected at document_start so it wraps `fetch`/XHR before X's first requests.
 * It has no access to extension APIs; it only posts sanitized findings to the content script.
 */

import { installNetworkObserver } from '@scrollkit/adapter-x/observer';
import { defineContentScript } from 'wxt/utils/define-content-script';

export default defineContentScript({
  matches: ['https://x.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  noScriptStartedPostMessage: true,
  main() {
    installNetworkObserver();
  },
});
