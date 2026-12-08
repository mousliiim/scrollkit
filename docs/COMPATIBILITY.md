# Compatibility, decisions and verified features

This page lists what ScrollKit stores and keeps stable, the technical decisions behind the codebase, the features it
must keep, and how each one is verified.

## Stable data and interfaces

| Data | Where it lives | Notes |
| --- | --- | --- |
| Player preferences (`quality`, `auto-next`, `captions`, `captions-translate`, `translate-to`, `pip-size`, `video-fit`, `split`, `theme`, `auto-replies`, `replies-speed`, `cinema`, `ambient`, fullscreen comment settings) and recent searches (`searches`, at most 8) | x.com `localStorage`, `scrollkit:*` | Survive reinstalling the extension (the site's storage outlives the extension id). |
| Watch history (`scrollkit:watched[:<account>]`) | x.com `localStorage` + `chrome.storage.local` (`history:watched*`) | 14 days, at most 1600 entries per account. |
| Where accounts are based | `chrome.storage.local` (`scrollkit-account-about`) | "About this account" answers by handle: two weeks, a day for "none", at most 2000 accounts. |
| Language | `chrome.storage.local` (`scrollkit-language`) | Chrome gives each unpacked folder its own extension id and storage: loading ScrollKit from another folder starts from the browser language. |
| Remote/screen language | relay origin `localStorage` (`scrollkit-language`) | |
| Remote preferences (`theme`: `system`, `dark`, `light`; `mode`: `buttons`, `pad`) | relay origin `localStorage` (`scrollkit-remote`, JSON) | Per phone browser; an added home screen app has its own storage on iOS. |
| Remote tab | `chrome.storage.session` (`scrollkitRemoteTab`) | Session data. |
| Remote launcher folder | `chrome.storage.local` (`scrollkitRelayFolder`) | Shown by the popup the next time the relay is not running. |
| Phone and screen sessions | relay memory, cookies `scrollkit-remote` (path `/`) / `scrollkit-screen` (path `/api/`) | Phones: 4 h; screens: 4 h, or 30 days when remembered. Restarting the relay asks phones and non-remembered screens to pair again. |
| Desktop key | `chrome.storage.local` (`scrollkitRelayKey`) | Random key the relay issued to this browser; only its SHA-256 hash is kept by the relay. |
| Relay state | `relay.json` (mode 0600) in `%APPDATA%\ScrollKit`, `~/Library/Application Support/ScrollKit` or `$XDG_CONFIG_HOME/scrollkit` (`SCROLLKIT_RELAY_STATE` overrides) | Hashes of desktop keys and of remembered screens' tokens, with names and expiry. `--no-persist` keeps everything in memory, `--forget-devices` clears it. |

Kept stable for phones, screens and bookmarks: relay port `4781`, routes `/`, `/screen`, `/screen/`, `/screen-boot.js`,
`/screen.js`, `/icon.png`, `/manifest.webmanifest`, the command `node remote/server.mjs --lan` (with `--lan`, `--configure-lan`, `--lang`; new:
`--tls-cert`, `--tls-key`, `--no-persist`, `--forget-devices`), the Host/Origin/loopback checks, the pairing code
format and limits, and the command set (see [PROTOCOL.md](PROTOCOL.md)). The extension and the relay ship together
and must come from the same version. The media route of version 1.0 (`/api/screen/media?url=`) answers 410: screens
load the current pages from the relay, so nothing outside a running relay depended on it.

### Windows and WSL

`--lan` creates the firewall rule `ScrollKitRemoteWindows` or `ScrollKitRemoteWSL` (scoped to the local subnet) and, in
WSL NAT mode, a port forward from the Windows LAN address to WSL. When the relay later runs on Windows, the forward
left by a WSL relay is removed (it would take the traffic first). This path needs administrator rights and is
verified manually (see below); the scripts are parsed by PowerShell in the checks.

## Decisions

- **D1** pnpm workspace (`apps/*`, `packages/*`, `packages/adapters/*`), pnpm 12 with its minimum release age
  policy; only esbuild may run install scripts.
- **D2** TypeScript strict with `noUncheckedIndexedAccess`; tests are type-checked with a relaxed config because
  fakes are partial.
- **D3** Biome for lint and format.
- **D4** WXT for the extension, auto-imports disabled (`imports.autoImport: false`).
- **D5** The in-page player stays vanilla TypeScript in a Shadow DOM: it is updated at media rate, moves into the
  Document Picture-in-Picture window and loads on every x.com page. React is used for the popup and the phone remote.
  The external screen stays vanilla with an ES5 bootstrap for TV browsers.
- **D6** Zod (`zod/mini`) at boundaries; TV-facing modules (`media.ts`, `screen.ts`) and constants stay Zod-free.
- **D7** No CSS framework: hand-written stylesheets on shared tokens (`packages/ui/src/tokens.css`), native
  `<dialog>`, Floating UI and Lucide.
- **D8** Transports: HTTP long poll (desktop), polling every 1.2 s (phones), SSE with polling fallback (screen).
  WebSocket was not adopted (measured latency is already ~30 ms; TV browsers handle HTTP/SSE more reliably).
- **D9** The relay is one dependency-free ES module; pages are built with stable file names.
- **D10** E2E builds (`dist/chrome-mv3-e2e`) grant the relay host permission; release builds keep it optional.
- **D11** Platform SDK with declarative capabilities; X is the first adapter (`packages/adapters/x`). The SDK, core,
  protocol, storage, ui and i18n never import an adapter (tested). See [ADAPTERS.md](ADAPTERS.md).
- **D12** Brand assets are versioned once in `assets/brand` and copied into builds; no web fonts.
- **D13** Version reset to 1.0.0 for the first ScrollKit release.
- **D14** Adaptive Media Engine ([MEDIA-ENGINE.md](MEDIA-ENGINE.md)): adapters describe media (`MediaDescriptor`) and
  declare a `PlatformDelivery`; the relay plans per receiver and serves opaque ids. The planner is pure
  (`@scrollkit/core/media`).
- **D15** One receiver runtime in ES5 for every browser (`apps/screen/src/boot.ts` + `src/runtime`), sharing the
  synchronization clock with core; the ES module only refines capabilities. No React on screens.
- **D16** Transports unchanged in kind: SSE + polling for screens, long poll for the desktop, polling for phones,
  HTTP byte ranges for media. No WebSocket, no WebRTC (see PROTOCOL.md).
- **D17** RAM-only block cache (128 KiB blocks, 2 MiB spans, 96 MiB budget), no disk cache; prefetch limited to the
  start (and MP4 index) of the next/previous media.
- **D18** Desktop key with trust on first use and an approval code printed by the relay for further browsers.
- **D19** Optional HTTPS on port 4782 with the person's certificate; plain HTTP stays on loopback in that mode.
- **D20** Remux, transcoding, HLS/DASH proxying and mDNS are documented extension points, not shipped.
- **D21** Player tools (`player-view/tools/`, pure geometry and annotations in `packages/core/src/tools`): a CSS
  transform on the active video and the drawing layer, never a resize or a re-encode. The view is a scale and a focus
  point of the picture, so it survives resizes, framing changes and the mini player. A picture larger than the stage
  always covers it; a smaller one may overhang a side by up to half its size, less as it nears the stage's size.
  Quick zoom 2.5×, at most 8×.
- **D22** Double right-click is detected on `pointerdown` (320 ms, 12 px); a single right-click opens ScrollKit's own
  video menu after that delay, and a right-click while it is open lets the browser's menu through.
- **D23** Captures never read the playing video (X's media is cross-origin, the canvas would be tainted): the frozen
  instant is decoded again by a separate CORS-enabled video (`video.twimg.com` answers x.com), best rendition first.
  An unreadable frame is reported, never exported. Drawings are kept per video for the session (30 videos), in
  picture coordinates.
- **D24** `Esc` closes, in order: the capture, the stroke being drawn, the drawing mode, then the zoom, before going
  back to X. Captions are native text tracks and scale with the zoom.
- **D25** The phone remote keeps polling over HTTP (no WebSocket, no service worker): the relay versions the lists
  and replies (`revisions` / `kept`), so a poll without changes carries only the small playback state. The phone
  advances the position itself from `time`, `rate` and the report's `age`.
- **D26** Touch pad gestures are recognized in one pure module (`apps/remote/src/gestures.ts`): a gesture commits to
  one meaning after 10 px and keeps it; vertical swipe changes video (up: next), a tap plays or pauses, a sideways drag
  seeks on release, one finger pans a zoomed picture, two fingers pinch (zoom) or scroll the visible desktop panel.
  Continuous input is paced (latest value for seek and zoom, summed deltas for scrolling, one request in flight).
- **D27** Reading a post or its replies on the phone never changes the desktop's panels; the desktop replies panel
  only opens from the settings sheet. `seek` carries the media key, so a seek sent just before the video changes does
  nothing.

## Bugs fixed

- **B1** HLS subtitle playlists never loaded (`captionCues(...).catch` on an array). Captions from `.m3u8`
  renditions work; a failing segment no longer drops the whole track.
- **B2** The phone remote stopped working for good when Chrome stopped the extension's service worker during a long
  poll (Chrome rejects the pending message; the content script treated the rejection as "remote disabled"). It now
  retries after 250 ms and only stops when the extension context is gone. This also made two browser tests flaky
  (about one run in two on the previous code). A remaining race in the search test (the helper tab can close before
  the test sees it) was fixed by checking the search request instead; `remote.spec.ts` then passed 10 runs out of 10.
- **B4** On Windows, a port forward left by a relay that ran in WSL (`portproxy` on the LAN address, port 4781)
  took the traffic before a relay started on Windows: the LAN check failed and phones reached nothing. The Windows
  setup now removes that forward when ScrollKit created it, and a relay refuses to start when another one already
  answers on this computer (another window or WSL).
- **B5** The popup listed the relay's LAN address before it was verified. The relay now publishes addresses only
  once they answer (`lan: checking | ready | unavailable | off`) and the popup explains a failure.
- **B3** The release workflow interpolated a manual input into a shell script; it is now passed through the
  environment.
- **B6** The modern screen module reloaded the primary source on every new state after switching to a fallback
  (`loadSource(media.url)` in `showPlayback`), so a failing primary was retried forever and the fallback list ran
  out. The new runtime keeps the working source for a media; regression test in `apps/screen/test/boot.test.ts`.
- **B7** Screen bootstrap and module had two divergent synchronization engines (2 s seek tolerance without rate
  correction in the bootstrap). Both now use `screenClock`.
- **B8** TV codec probes could rule out original H.264 MP4 files before playback, and Diagnostics used `Object.hasOwn`,
  which is absent in older browsers. The relay now allows a TV to try the original MP4 and the ES5 panel exposes the plan reason.

## Feature matrix

Every feature below exists in the current build. "Verified" names the automated check (unit = Vitest, e2e =
Playwright against the synthetic x.com and an in-process relay) or "manual" when a person has to check it.

| # | Feature | Verified |
| --- | --- | --- |
| F1 | MAIN-world network observer at document_start (fetch + XHR) | e2e (fetch wrapped before page scripts) + manifest check |
| F2 | Clip extraction & sanitization (MP4 only, twimg allowlist, protected/withheld flag) | unit models/contracts |
| F3 | Launcher button (fixed) + per-video "Play in ScrollKit" buttons | e2e (launcher, per-video button) |
| F4 | Vertical feed, scroll snapping, ±2 mounted frames | e2e (≤5 mounted videos) |
| F5 | Discovery: current timeline, Home mixers (TVHomeMixer, MediaTabVideoMixer), related (ImmersiveMedia) | unit feed + e2e (Home mixers) |
| F6 | Start from a specific post/video (seed by post, poster, source) | unit feed + e2e (exact video from button) |
| F7 | Topic search (native X search in hidden tab, pagination) | unit feed + e2e (helper-tab search) |
| F8 | Shuffle (random feed), from the phone or the player header (dice button) | unit feed + e2e remote + e2e player |
| F9 | Watch history (14 days, per account, skip seen) | unit storage/feed + e2e |
| F10 | Play/pause, previous/next, ±5 s, wheel scrub | e2e player + remote |
| F11 | Volume, mute/unmute | e2e player + remote |
| F12 | Speed 0.25×–2× with smooth ramp, presets, reset | unit rate + e2e |
| F13 | Hold ½× / 2× (player and phone) | e2e (hold 2×) |
| F14 | A–B loop with requestVideoFrameCallback | manual |
| F15 | Quality menu (auto adaptive, best, fixed) | unit pickVariant |
| F16 | Download MP4 | manual |
| F17 | Document Picture-in-Picture mini player + sizes (compact/balanced/large) | layouts rendered at mini sizes (screenshot suite); PiP window manual |
| F18 | Fullscreen in tab, presentation fullscreen (window) from phone | manual |
| F19 | Fit / fill | e2e player + remote |
| F20 | Captions (embedded tracks, HLS WebVTT playlists) | unit (HLS bug B1 fixed) |
| F21 | Auto-next | e2e (preference stored) |
| F22 | Replies panel, nested replies, load more, profile card | unit + e2e |
| F23 | Replies auto-scroll (+ speed 0.5–2×, new) | e2e state (screenshot suite); scrolling behaviour manual |
| F24 | Fullscreen on-screen comments (size, transparency, speed, pause) | unit conversation |
| F25 | Post caption over the video in a presentation (fullscreen started from the phone), not in the reader's own fullscreen; idle hiding | unit fullscreen-idle + e2e watch-panels |
| F26 | Like / repost / bookmark (GraphQL + native fallbacks, bookmark helper tab) | unit + e2e (like confirmed) |
| F27 | Copy post link | manual |
| F28 | Theme system/light/dark | e2e |
| F29 | Keyboard shortcuts + help panel, focus trap | e2e |
| F30 | French/English (popup, player, remote, screen, relay CLI/errors) | unit + e2e (popup → player FR) |
| F31 | Popup: state, open/return player, reload X, go to X | e2e popup |
| F32 | Phone remote enable/disable + pairing code + LAN URLs | e2e remote |
| F33 | Phone pairing (6 digits, rate limit, cookie session 4 h) | e2e + security tests |
| F34 | Phone controls (transport, speed, volume, replies, display settings, captions, auto-next) | e2e remote |
| F35 | Phone comments list with pagination | e2e remote |
| F36 | Phone post actions with result tracking | e2e remote |
| F37 | Phone discovery (search/shuffle) with progress | e2e remote |
| F38 | External screen pairing, SSE + polling, ES5 fallback | unit boot + e2e |
| F39 | Screen playback sync (clock, drift correction, loop wrap) | unit + e2e (drift < 1.5 s) |
| F40 | Screen media proxy + fallbacks (≤480p preferred) | unit + e2e (proxy only) |
| F41 | Audio transfer to screen | e2e |
| F42 | Screen overlays (caption, subtitle, fullscreen comment) | unit boot |
| F43 | Restricted media excluded from screen | unit contracts |
| F44 | Reconnection (remote offline, SSE retry, snapshot timeout) | e2e (relay outage) |
| F45 | Windows LAN firewall + WSL NAT portproxy auto-configuration | manual (UAC elevation) |
| F46 | Windows installer (cmd + PowerShell) and portable ZIP | installer run on Windows + ZIP tested |
| F47 | Pause page videos while the player is open | e2e |
| F48 | Resizable split between video and replies (pointer + keyboard) | manual |
| F49 | Resume position & loop per clip when navigating back | manual |
| F50 | Engagement counts (likes/reposts/bookmarks) in player, fullscreen caption and comments | e2e |
| F51 | Platform registry, capabilities and adapter contract | unit (platform-sdk, adapter-x) |
| F52 | Phone remote views (Playback, Up next with Discover and History, Replies, Screens) driven by platform capabilities | e2e remote + screenshot suite |
| F94 | Phone remote playback view: session chip (computer or named screens) with the connection state, now-playing row opening the post sheet (full text, poster, actions, links to X), progress bar with seeking, post actions, buttons or touch pad mode, speed sheet, volume; mini player outside the main view | e2e remote + unit remote + screenshot suite |
| F95 | Phone touch pad: swipe to change video, tap, sideways scrub, two-finger scroll of the desktop panel, pinch and zoom buttons for the desktop picture (Smart Zoom) | unit gestures + e2e remote (synthetic pointers) |
| F96 | Phone connection states: connecting, unpaired (with an "ended session" notice), player closed, reconnecting with the last state kept, offline with the fix and a retry; polling backoff | unit remote + review captures |
| F97 | Phone light and dark themes (system by default), landscape layout, iOS safe areas, add to home screen (manifest, Apple meta tags) | review captures (simulated iPhone/Android sizes); manual on devices |
| F53 | Popup: platform context, mini player action, relay panel (code, addresses, copy, devices), screen instructions | e2e popup + screenshot suite |
| F55 | Double-click remote launchers (Windows, macOS/Linux): reuse an installed Node.js (PATH, installers, nvm, Volta, Scoop, Homebrew, fnm, asdf) or download it; register `scrollkit://start-remote` and a Start menu shortcut (Windows) so the popup can start the remote; the installer does the same | download + checksum + reuse run on Linux and Windows (`-NoStart`); relay start with `--lan` manual |
| F56 | Post text, author, date and X actions under the video (wide windows) or between the video and the panels (narrow), with "Show more"; mentions and hashtags in post and reply text open on X, web links in a new tab; reserved height so the video keeps its size from one post to the next | screenshot suite + e2e player |
| F57 | Media descriptors from the X adapter (renditions, sizes, codec hints, bitrates, restrictions) | unit relay/protocol |
| F58 | Opaque media ids, per-screen grants, epochs, expiry; arbitrary URLs refused | unit + integration (engine) + e2e |
| F59 | Receiver capability detection (canPlayType, MSE, MediaCapabilities, features, display) and negotiation | unit (runtime) + e2e (diagnostics) |
| F60 | Playback Planner (direct play, alternatives, explicit refusal) and quality modes | unit (planner) + integration |
| F61 | Quality Controller with hysteresis, throughput from measurements | unit |
| F62 | Byte ranges (206/200/416, suffix, open, If-Range), block cache, read-ahead with backpressure | unit + integration |
| F63 | Prefetch of the next media (head, MP4 index at the end), preemption by current playback | unit + integration |
| F64 | Universal ES5 receiver runtime, explicit state machine, classified errors, bounded retries | unit (runtime, B6) + e2e (Chromium, Firefox) |
| F65 | Synchronization with relay clock offset estimation (epoch/seq ordering) | unit + e2e + benchmark |
| F66 | Several screens at once, each with its own plan | integration + e2e |
| F67 | Audio ownership confirmed by the screen, return to the desktop on disconnect | integration + e2e |
| F68 | Device management: rename, remember (30 days), revoke, revoke all, quality per screen | integration + e2e |
| F69 | Desktop key and approval code; phone code single use and rotating | unit + integration + e2e |
| F70 | Connection Doctor (phone, popup data, screen panel) with local export without secrets | integration + e2e |
| F71 | QR codes: popup (remote address), screen lobby (screen code) | unit (decode with jsqr) + screenshots |
| F72 | Optional HTTPS for the local network (`--tls-cert`, `--tls-key`) | unit (tls) |
| F73 | Side column with Up next / Replies / History tabs (ARIA tabs, arrow keys); Up next lists the loaded next videos of the feed with their source and the autoplay switch | e2e player + watch-layout (focus, replies scroll, transport widths) + screenshot suite |
| F82 | Video rows of Up next and History: one row design (16:9 thumbnail, vertical and square videos whole on black, X's duration when sent with the post, post age or watch time, the reader's likes and bookmarks); loading, error and end-of-feed states; ↑/↓ between rows; the focus stays in the list when a row plays or leaves it; a new feed started inside the player keeps the panel on screen; a history video of an earlier feed starts related videos | unit protocol/adapter (duration) + e2e watch-lists + screenshot suite |
| F83 | Row menu (`…`, right click, Menu key): like and bookmark on X with their current state, copy link, open the post or the author on X, remove from the history; ↑/↓/Home/End in every player menu, `Esc` returns to the button | e2e watch-lists |
| F74 | Cinema mode (`C`), remembered in `scrollkit:cinema`; hidden in narrow windows, the mini player and fullscreen (`C` does nothing there); the settings menu repeats Autoplay while the column is hidden | e2e player |
| F75 | Ambient light in cinema mode: the bars beside the picture take its blurred colors, inside the stage only; fades with cinema | e2e player (state) + screenshot suite; look manual |
| F78 | Like, repost and bookmark replies from the player (same post actions as the video's post, state read from the conversation); reply opens X's composer | e2e player |
| F76 | Where accounts are based (X "About this account"): post author row, reply headers, profile card; looked up automatically for the first six replies of a post, then only for a reply the reader points at, focuses or opens (auto-scroll alone asks nothing), paced, saved two weeks; replies keep to a budget and leave X's last requests to profile cards; a rate limit waits for X's reset and resumes on its own; places X flags as possibly inaccurate are marked | unit about + e2e player |
| F79 | X's check marks: blue (people), gold (organizations), grey (governments), next to the post author, reply authors and in the profile card | e2e player + screenshot suite |
| F81 | Captions menu: off, original language, or translated into the reader's translation language (any language Chrome's translator handles, chosen there; the browser's language by default), nearest cues first; the original text stays when translation fails | unit caption-translate + e2e player |
| F80 | Translate a post's description or a reply written in another language than the player's, with the browser's on-device translator (shown only when the browser has one) | unit translate + e2e player |
| F84 | Header search (`/`): X's video search for a topic as a new feed, recent searches (`scrollkit:searches`) as a combobox (↑/↓, `Esc`, `Shift`+`Delete`), collapsed into a button in narrow windows; the background search tab reads up to five pages then closes, later pages come from that buffer | e2e player + remote (search) |
| F85 | X feed panel (`X`): the reader's home timeline (`HomeTimeline`), text, photos, videos (played in the player), quotes, reposts; like and bookmark; Translate; endless scrolling; a post view with the post and its replies (`TweetDetail`), opened by the reply count, closed by the arrow or `Esc` | unit home + e2e player |
| F86 | Description panel: **Show more** opens the whole post beside the video (over the side column, over the stage in cinema, a bottom sheet in narrow windows) without resizing the stage; `Esc`, ✕ or **Show less** closes it | e2e player |
| F87 | Hover preview of Up next and History thumbnails (mouse only, not with reduced motion) | e2e watch-lists |
| F88 | Ambient light outside cinema mode (`scrollkit:ambient`, settings) | e2e player (state) |
| F89 | Loading skeletons: stage, transport and post row while a feed or a search loads (the previous video's ambient light is hidden), placeholder rows in Up next, the X feed, the post view and the replies | e2e player |
| F90 | Smart Zoom: double right-click zooms 2.5× around the pointer while the video plays; wheel (up to 8×) and drag while zoomed; reset by double right-click, `Esc`, ⟲ or the next video; `+` / `-`; level, map and buttons over the picture; the controls are never transformed | e2e player-tools + unit core tools |
| F91 | Video context menu on a single right-click (zoom here, reset, capture, draw); a second right-click shows the browser's menu | e2e player-tools |
| F92 | Capture workshop (`S`): frozen frame, whole image, zoomed area or a selection (handles, arrow keys), with or without drawings; copy (`Enter`) or download a PNG at the source resolution; failures are reported | e2e player-tools |
| F93 | Drawing (`D`): pen, highlighter, arrow, rectangle, ellipse, eraser (`1`–`6`), six colors, three thicknesses, undo/redo (`Ctrl`+`Z`, `Ctrl`+`Shift`+`Z`), clear; drawings follow the zoom and resizes and stay per video for the session | e2e player-tools + unit core tools |
| F77 | Profile card for the post author and reply authors: banner, verified mark, bio, place, profile location, join date, connection source, following and followers | e2e player + screenshot suite |

## Manual verification still needed

No X account, physical device or administrator rights are available to the automated checks:

- On the real X with a signed-in account: the whole flow, including post actions and topic search.
- Document Picture-in-Picture window (F17), window fullscreen from the phone (F18), A–B loop (F14), download (F16),
  copy link (F27), split drag (F48), resume position (F49).
- Windows / WSL `--lan` setup with elevation (F45), including the removal of a WSL forward when the relay moves to
  Windows.
- Safari on iOS and Android browsers for the remote; smart TV and console browsers for the screen — see the matrix and
  the physical checklist in [RECEIVERS.md](RECEIVERS.md). On real phones: the touch pad's feel (thresholds, flicks,
  pinch, two-finger scroll), Safari's edge swipes and home indicator next to the pad and the tab bar, haptics
  (Android only), adding to the home screen and the standalone app on iOS and Android.
- HTTPS mode with a certificate trusted by real devices (F72), and the LAN self-check on port 4782 on Windows/WSL.
- Player tools on the real X: the capture's CORS decode of each rendition, clipboard writes from the Document
  Picture-in-Picture window, a touchpad pinch (ctrl+wheel) and two-finger touch zoom on touch screens, and the
  browser's own handling of `Esc` in fullscreen (it leaves fullscreen before ScrollKit sees the key).
- Double-clicking the launchers on a real desktop (Windows SmartScreen, macOS Gatekeeper prompts) and the first relay
  start they perform.
