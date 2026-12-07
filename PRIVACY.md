# ScrollKit privacy

ScrollKit has no server, account, analytics, telemetry or developer data collection. Everything runs in your browser
and, if you use the phone remote or an external screen, in a relay on your own computer.

- **X pages.** On `https://x.com/*`, the extension reads X's own timeline responses in the page to find playable
  videos and post details, and requests related videos, search results, replies and profile pictures from X and X's
  media servers with the session already open in your browser. For the authors on screen (the post's author, the
  replies you can see, a profile card you open), it reads X's "About this account" panel to show where X places the
  account. These public answers (country or region, connection source) are kept for two weeks in the extension's
  own storage (`scrollkit-account-about`) so the same accounts are not asked about again, and never leave your
  computer. It never stores your X credentials.
- **Translation.** "Translate" under a post or a reply uses your browser's built-in on-device translator: the text is
  translated on your computer and is not sent anywhere. The browser may download a language model the first time.
  Only when the browser cannot translate does a "Google Translate" link appear; selecting it opens the text in
  Google Translate in a new tab.
- **Post actions.** Likes, reposts and bookmarks are sent to X only when you select them, from the player or the phone.
- **Preferences.** Quality, theme, framing, mini-player size, autoplay, captions, replies auto-scroll and its speed,
  and on-screen comment settings are stored in the x.com site storage (`scrollkit:` keys). A bounded watch history
  (14 days, per X account) is stored there and in the extension's storage so already-watched videos can be skipped.
  The language is stored in the extension; the phone remote and the screen remember theirs in the browser.
- **Toolbar popup.** Chrome's `activeTab` permission lets the popup see the address of the active tab when you open
  it, to tell whether the site is supported, or to reload it.
- **Files and clipboard.** Downloading saves an MP4 to your device. Copying a link writes the post's address to your
  clipboard.
- **Phone remote (optional).** The local relay carries playback commands, discovery requests, post actions and the
  player status: playback state, the current post (author, text, date, public counts, and the addresses of its
  thumbnail and author picture, which the phone then loads from X's image server), replies while the phone shows
  them. Pairing codes and sessions live in the relay's memory. Chrome asks for permission to reach the relay on
  `127.0.0.1` when you enable it; the relay then gives this browser a random key, stored in the extension
  (`scrollkitRelayKey`). When you search a topic from the phone, the extension opens X's search in a
  temporary background tab with your session.
- **External screens (optional).** A screen you approve receives the current video (through the relay, from X's
  media server, under random identifiers — never the video's address), its caption and author, and the playback
  state. To choose a version it can play, the screen tells the relay which video formats it supports, its screen size
  and, when the browser exposes them, a rounded network speed and the data-saver setting; it reports playback
  measurements (start time, buffering, drift). These stay in the relay's memory. Videos marked as protected or
  restricted are not sent. X login data never leaves your computer's browser.
- **Relay state.** The relay keeps one small file in your user folder (`relay.json`): fingerprints (SHA-256) of the
  browser keys it trusts and of the screens you chose to remember, with their names and expiry dates. No video,
  history or X data. `--no-persist` keeps everything in memory; `--forget-devices` clears the file.
- **Diagnostics.** The Connection Doctor shows what the relay and each screen measured. Its export is a file on your
  phone, without codes, keys or video addresses; it is never sent automatically.
- **Remote launcher.** `Start ScrollKit Remote` uses Node.js when it is installed. Otherwise, and only if you
  accept, it downloads the current Node.js LTS from `nodejs.org` (checked against the official SHA-256 list) into
  your user folder. Nothing else is downloaded or sent.
- **Remote folder.** The popup remembers the folder of the remote launcher (reported by the relay on this computer)
  to show it the next time the remote is not running. It stays in the extension's local storage.
- **Network.** The relay listens on your computer only, unless you start it with `--lan`; it then accepts devices on
  your private network over plain HTTP (or HTTPS with your own certificate). Use it on networks you trust. The
  relay only downloads videos from the platform's media servers, never from local addresses.
