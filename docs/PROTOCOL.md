# ScrollKit network protocol

Contracts live in `packages/protocol`. Every receiver validates what it gets: the relay sanitizes desktop states
and phone commands, the extension validates relay responses and every runtime message, the remote and the screen
parse relay responses into safe defaults.

## Relay (`http://<host>:4781`)

The relay listens on `127.0.0.1` by default. With `--lan` it accepts private IPv4 peers (10/8, 172.16/12,
192.168/16, 169.254/16) and only the Host values `localhost`, `127.0.0.1` and the verified LAN addresses. With
`--tls-cert`/`--tls-key` the local network uses HTTPS on port 4782 (same routes) and plain HTTP stays on loopback.
Every LAN address has a request budget (40 per second, bursts of 160); loopback is not limited.

The screen protocol is versioned (`ENGINE_PROTOCOL = 2`, `packages/protocol/src/probes.ts`): receivers send their
version in `hello`, snapshots carry `v`. The extension and the relay ship together.

### Pages

| Route | Content |
| --- | --- |
| `/`, `/index.html` | Phone remote (`/remote.js`, `/remote.css`). `/#screen=<code>` opens its Screens view with a screen code filled in |
| `/screen`, `/screen/`, `/screen.html` | External screen (`/screen-boot.js` universal ES5 runtime, `/screen.js` ES2017 enhancements, `/screen.css`) |
| `/favicon.svg`, `/favicon.ico`, `/apple-touch-icon.png` | Favicons (official exports) |
| `/manifest.webmanifest`, `/icon-512.png` | Web app manifest of the phone remote (add to home screen) and its large icon. No service worker: the relay is plain HTTP on the local network |
| `/scrollkit-mark.svg`, `/scrollkit-logo.svg` | Brand mark and logo used by the pages |
| `/icon.png` | App icon (128×128) |

Pages are served with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
and `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
plus `img-src 'self' https://pbs.twimg.com` (thumbnails and avatars) and, on the screen only, `media-src 'self'`
(media come from the relay only).

### Desktop API (extension service worker only)

Requires a loopback peer, Host `localhost`/`127.0.0.1`, `X-ScrollKit-Desktop: 1`, either no Origin or a
`chrome-extension://` Origin, and — except for `claim` — `X-ScrollKit-Desktop-Key: <key>` issued by this relay.

| Route | Body | Response |
| --- | --- | --- |
| `POST /api/desktop/claim` | `{ approval? }` | `{ key }` when the relay knows no desktop yet or the approval code (printed by the relay) matches; `409 { approval: 'approval-required' \| 'approval-invalid' }`; `429` after 5 wrong codes per minute |
| `GET /api/desktop/info` | — | `{ code, urls, lan, lanError?, launcher, folder?, active, phones, screen, devices: DeviceSummary[] }` |
| `GET /api/desktop/diagnostics` | — | Connection Doctor JSON (see [MEDIA-ENGINE.md](MEDIA-ENGINE.md#diagnostics-connection-doctor)) |
| `POST /api/desktop/poll` | `{ state: RemoteStatus }` (≤ 120 kB) | `{ screenConnected, screenAudio, commands: RemoteCommand[] }`, answered as soon as a command is queued, else after 620 ms (screen connected) or 2.4 s |
| `POST /api/desktop/wake` | `{}` | flushes queued commands while a screen watches |
| `POST /api/desktop/stop` | `{}` | the player closed: state reset, the media session (epoch) ends |
| `POST /api/desktop/disconnect` | `{}` | remote disabled: every device revoked, new pairing code |
| `POST /api/desktop/screens/approve` | `{ code, remember? }` | `{ connected, id }`; 10 failures per minute |
| `POST /api/desktop/devices/<action>` | see below | `{ ok }` |

A key that the relay does not know answers `401 { claim: 'open' | 'approval' }`; the extension then claims again.

### Phone API

| Route | Auth | Body | Response |
| --- | --- | --- | --- |
| `POST /api/pair` | 5 failures/min/address, 30/min overall | `{ code }` | `{ paired, active, state }` + `scrollkit-remote` cookie (HttpOnly, SameSite=Strict, 4 h). The code is single use: it rotates after a pairing and every 10 minutes |
| `GET /api/status` | cookie optional | `?lists=<rev>&comments=<rev>` (optional) | `{ paired, active, state?, revisions?, kept? }` (`state` without media), header `X-ScrollKit-Relay`. See [phone status](#phone-status) |
| `POST /api/command` | paired | `RemoteCommand` (+ optional `requestId`, 16 hex) | `{ received, id?, duplicate? }`; a repeated `requestId` is acknowledged with the same `id` and never queued twice; 409 when the player is closed or the post changed; 429 when 12 commands are queued |
| `POST /api/screen/approve` | paired, 10 failures/min/address | `{ code, remember? }` | `{ connected, id }` |
| `POST /api/screen/disconnect` | paired | `{ id? }` | revokes one screen, or every screen |
| `GET /api/devices` | paired | — | `{ self, devices: DeviceSummary[] }` |
| `POST /api/devices/<action>` | paired | see below | `{ ok }` |
| `GET /api/diagnostics` | paired | — | Connection Doctor JSON |

Device actions (phone and desktop): `rename { id, name }` (≤ 40 printable characters), `revoke { id }`,
`revoke-all { role? }`, `remember { id, remember }`, `quality { id?, mode }` (`auto`, `original`, `data-saver`,
`quality`, `compatibility`; without `id`: every screen), `audio { id? }` (a screen id moves the sound there, no id
brings it back to the computer).

`DeviceSummary` = `{ id, role, number, name, browser, online, remembered, expiresAt }` plus, for screens,
`{ state, quality, audio: 'here' | 'requested' | 'off', label, error }`.

POST bodies must be `application/json` (≤ 3 kB unless stated) and same-origin when an Origin is sent.

### Screen API

| Route | Auth | Response |
| --- | --- | --- |
| `POST /api/screen/request` | — | `{ phase: 'pending', code }` + `scrollkit-screen` cookie (path `/api/`, HttpOnly, SameSite=Strict); an already paired screen gets its snapshot |
| `GET /api/screen/status` | screen cookie | `ScreenSnapshot` |
| `POST /api/screen/hello` | paired screen | body `{ capabilities: ReceiverCapabilities }` → `ScreenSnapshot` (re-planned) |
| `GET /api/screen/events` | paired screen | `text/event-stream` of `ScreenSnapshot`, heartbeat every 4 s, `retry: 3000`; one stream per screen |
| `POST /api/screen/report` | paired screen | body `ReceiverReport` (+ `linkBitsPerSecond`) → `{}` |
| `POST /api/screen/audio` | paired screen | body `{ enabled }`: the person wants (or no longer wants) the sound here |
| `GET /api/screen/probe` | paired screen | 256 KiB of random bytes (link throughput), at most every 4 s |
| `GET/HEAD /api/media/<media>/<source>` | paired screen with a grant, or native retry ticket with a grant | byte ranges of the planned source (see [MEDIA-ENGINE.md](MEDIA-ENGINE.md#delivery-ranges-and-cache)) |
| `/api/screen/media` | — | `410`: the URL-based proxy of earlier versions is gone |

For the current media, a paired `HEAD` with `X-ScrollKit-Media-Ticket: 1` can return `X-ScrollKit-Media-Ticket`.
The runtime appends it as `?play=<ticket>` when retrying the same media path. The ticket is signed by the relay,
expires after 10 minutes and is scoped to the paired screen, rendition, requester address and relay host and scheme.
The relay checks the existing pairing and media grant again on use. Diagnostics omit the ticket and URL.

`ScreenSnapshot` = `{ phase: 'pending', code } | { phase: 'expired' } | { phase: 'connected', v, now, device: { id,
name }, audioWanted, playback? }` where `playback` = `{ paused, muted, rate, volume, age, epoch, seq, audio:
'desktop' | 'here' | 'other' | 'off', quality, media }` and `media` is `{ unavailable: true }`, `{ unsupported: true,
reason }` or `{ id, url, fallbacks, sources: [{ id, path, container, videoCodec, width, height, bitrate, label }],
reason, key, jump, time, duration, stalled, loop, fit, text, subtitle, author, name, avatar, date, counts,
screenComment }`. `url` and `fallbacks` repeat the planned order of `sources`; every path matches
`/api/media/<id>/<id>` (parsers drop anything else).

`ReceiverCapabilities` and `ReceiverReport` are defined and bounded in `packages/protocol/src/engine.ts`.

### Phone status

Phones poll `/api/status` every 1.2 s while connected (backing off to 5 s while the relay does not answer, paused
while the page is hidden). To keep that cheap on mobile data, the relay versions the large parts of the state:

- `revisions: { lists, comments }`: short hashes (`[a-z0-9]{1,16}`) of `history` + `upNext`, and of `comments`;
- a phone sends back the revisions it holds (`?lists=…&comments=…`); when they still match, the relay leaves those
  parts out of `state` and says so in `kept: { lists, comments }`. The phone keeps its copy. An unknown or stale
  revision always gets the full parts. Replies are only sent to a phone that opened them (`phone-replies`), and a
  revision never unlocks them;
- `state.age` (ms, ≤ 60 000): how old the desktop report is. With `time` and `rate`, the phone advances the
  position locally between polls.

## Player status (`RemoteStatus`)

Sent by the desktop in every poll and sanitized by the relay (`remoteStatus`). Phones receive it without the media
block. Besides playback (`paused`, `muted`, `volume`, `rate`, `rateTarget`), replies, fullscreen comment settings,
captions, discovery progress and post action results, it carries:

- `post`: `{ id, author, name (≤ 80), text (≤ 1000), poster, avatar, date, likeCount, repostCount, bookmarkCount,
  replyCount, like, bookmark, repost, pending[] }` for the now-playing card (images: public `pbs.twimg.com` paths only);
- `post.url`, `post.profileURL`: links to the post and its author, accepted only as `https://<site>/<handle>/status/<id>`
  (or `/i/status/<id>`) and `https://<site>/<handle>`, without query or fragment; `''` otherwise;
- `platform`: `{ id, name, capabilities[] }` — unknown capabilities are dropped; phones hide the views and actions
  a platform does not declare;
- `key`, `time`, `duration`, `stalled`: the current video's media key and position (s), for the phone's progress bar
  and seeking;
- `zoom`: `{ scale (1–8), x, y (0–1) }` of the desktop picture (Player Tools), `null` while no video can be zoomed
  or a capture is open;
- `panel`: the side panel visible next to the video (`up-next`, `replies`, `history`, `x-feed`) or `null`; the phone's
  two-finger scroll goes there;
- `upNext`: `{ source ('home', 'page', 'related', 'search', 'shuffle'), topic, phase ('idle', 'loading', 'error',
  'end'), items[] }`, at most 12 rows shaped like history items (`duration` in seconds when known);
- `media`: `{ unavailable: true }` (restricted post) or `{ descriptor: MediaDescriptor, upcoming: [{ role: 'next' |
  'previous', descriptor }], key, jump, time, duration, stalled, loop, fit, text, … }`, sent only while a screen is
  connected. Phones never receive it.

## Commands (`RemoteCommand`)

Plain strings (kept for existing phones): `previous`, `next`, `toggle-play`, `toggle-mute`, `rewind`, `forward`,
`slower`, `faster`, `reset-speed`, `replies`, `replies-auto`, `replies-up`, `replies-down`, `fullscreen`,
`fullscreen-comments`, `fullscreen-comments-pause`, `fit`, `fill`, `auto-next`, `captions`, `phone-replies-more`.

Objects (discriminated by `command`):

| Command | Fields | Rules |
| --- | --- | --- |
| `speed` | `rate` | 0.25–2, rounded to 0.01 |
| `speed-preview` | `rate` | `0.5`, `2` or `null` (release); expires after 3.5 s unless renewed |
| `volume` | `volume` | 0–1, rounded to 0.01 |
| `comment-size` / `comment-transparency` / `comment-speed` | `value` | 50–140 / 0–90 / 25–200, steps of 5 |
| `phone-replies` | `open` | boolean |
| `post-action` | `id`, `postId`, `kind`, `enabled` | `id` assigned by the relay; `kind` ∈ like, bookmark, repost |
| `shuffle` / `search` | `id`, `topic` (search) | topic ≤ 120 characters, whitespace collapsed |
| `history-play` | `key` | media key of a history or up-next row |
| `seek` | `key`, `time` | 0–86 400 s, rounded to 0.01; ignored unless `key` is still the current video |
| `zoom` | `scale`, `x`, `y` | scale 1–8 (rounded to 0.01), focus 0–1 (rounded to 0.001); ignored during a capture |
| `scroll` | `delta` | −3–3 panel heights, ≠ 0, rounded to 0.001; scrolls the visible side panel |

The relay keeps only the latest value of `speed`, `speed-preview`, `volume`, `phone-replies`, `seek`, `zoom` and comment settings,
replaces a pending discovery with a new one, and drops commands older than 2.5 s instead of replaying them late.

## Why not WebSocket

Measured phone → desktop latency is under 100 ms at p95 with long polling (see BENCHMARKS.md), screens receive pushes
over SSE, and every receiver → relay message (hello, report, audio) is a small, rare POST. WebSocket would add a
second transport to maintain while TV, console and captive-network browsers handle plain HTTP and SSE more reliably,
and SSE falls back to polling already. Media stay plain HTTP ranges, which every video element understands.

## Extension messages

Defined in `packages/protocol/src/runtime.ts` and `observer.ts`:

| Channel | From → to | Messages |
| --- | --- | --- |
| `scrollkit.timeline.v1` (`window.postMessage`) | MAIN → ISOLATED | timeline `{ name, id, context, clips, features?, toggles?, variables?, relay, from?, cursor? }`; bookmark `{ bookmark: { id, enabled, ok } }` |
| `scrollkit.popup` | popup → content | `state` (answer: `{ site, platform, ready?, open, floating, post, theme }`), `open`, `mini` (opens the player; moves it to the mini player when the page has a user gesture, otherwise focuses the Mini player button) |
| `scrollkit.remote` | service worker → content | `start` |
| `scrollkit.remote.setup` | popup → service worker | `status`, `enable { tabId }`, `disable`, `approve { code }` (relay approval code), `device { action, id?, code?, name?, mode?, remember? }`, `diagnostics` |
| `scrollkit.remote.poll` | content → service worker | `poll { state }`, `wake`, `stop` |
| `scrollkit.window` | content → service worker | `state`, `enter`, `leave { restore }` |
| `scrollkit.search.native` | port content ↔ service worker; helper tab → service worker | `page { topic, cursor }`, `ping`; results `{ clips, cursor, from }`; `next` |
| `scrollkit.bookmark.native` | content ↔ service worker | `open { postId, enabled }`, `ready`, `result` |
