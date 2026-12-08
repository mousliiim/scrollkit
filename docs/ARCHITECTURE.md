# ScrollKit architecture

ScrollKit is a pnpm monorepo in strict TypeScript. Apps are what users run; packages hold the shared logic.
Dependencies flow in one direction:

```
platform-sdk ← protocol ← storage ← core ← adapters/x ← apps
                  i18n ─────────────────────┘   ui ← apps
```

The platform SDK depends on nothing; `core`, `protocol`, `storage`, `ui` and `i18n` never import an adapter
(enforced by a test). X specifics live in `packages/adapters/x` and, for validation at trust boundaries, in the X
media rules of `packages/protocol` (shared by the extension, the relay and the screen without pulling the adapter).

```
scrollkit/
├── apps/
│   ├── extension/   Chrome extension (WXT, Manifest V3)
│   ├── remote/      Phone remote (React + Zustand), served by the relay at /
│   ├── screen/      External screen (vanilla TS + ES5 bootstrap), served at /screen
│   └── relay/       Local Node.js relay on port 4781, bundled into one file
├── packages/
│   ├── platform-sdk/  Adapter contract, capabilities, registry, normalized content, media policies
│   ├── adapters/x/    Everything about X: observer, GraphQL client, feeds, actions, replies, captions, xAdapter
│   ├── protocol/      Contracts and validation (Zod at boundaries): clips, commands, status, messages, HTTP
│   ├── core/          Media engine: deck, rate ramp, captions (WebVTT), window modes, keyboard, conversation, screen clock
│   ├── storage/       Preferences, watch history, chrome.storage abstraction, IndexedDB store
│   ├── ui/            Design tokens, brand marks, Lucide icons, popovers (Floating UI), press-and-hold, React primitives
│   └── i18n/          English/French catalog, DOM bindings, language state
├── assets/          brand/ (logos, icons, banners, social) · screenshots/
├── downloads/       portable ZIP linked from the README
├── packaging/       Windows installer and portable launchers
├── remote/          compatibility launcher for the relay
├── tests/           integration/ (Vitest), e2e/ (Playwright), screenshots/, bench/, fixtures/
├── tools/           packaging, artifact verification, licenses, fixture and demo media, Vite plugins
└── docs/            this folder
```

## Extension (apps/extension)

| Entry point | Context | Runs | Role |
| --- | --- | --- | --- |
| `entrypoints/observe.content.ts` | MAIN world | `https://x.com/*`, `document_start` | Wraps `fetch` and `XMLHttpRequest.send` before X's first request; posts extracted clips and observed operation ids to the content script. No extension API, no Zod. |
| `entrypoints/content/index.ts` | ISOLATED world | `https://x.com/*`, `document_start` | Validates observer messages, owns the X client, discovery feed and post actions, mounts the launchers and the player at `DOMContentLoaded`. Also acts as search/bookmark helper in tabs opened by the service worker. |
| `entrypoints/background.ts` | Service worker | MV3 | Helper tabs for native search and bookmarks, window fullscreen for the phone remote, bridge to the relay. |
| `entrypoints/popup/` | Popup (React) | toolbar | Platform context, opens or returns to the player or the mini player, manages the relay (pairing code, addresses, devices), language. |

WXT generates the manifest. `tools/verify-artifacts.mjs` asserts after every build that the observer is a MAIN-world
`document_start` script, that permissions are unchanged (`activeTab`, `storage`, optional `http://127.0.0.1/*`),
that icons are the official exports at their exact size and that every referenced file exists.

### Entry points on x.com

`content/launcher.ts` adds a fixed launcher (official logo, top right) and a small button with the mark and a
tooltip on every native video. Styles are scoped by id/class prefixes; one `MutationObserver` batches new players per
animation frame; buttons are never duplicated across SPA navigations.

### The player

The in-page player is a Shadow DOM overlay (`player-view/`) driven by plain TypeScript: it receives media-rate
updates (`timeupdate`, rate ramps, A–B loops) and moves into a Document Picture-in-Picture window for the mini
player. The view only renders; state lives in:

- `core/deck.ts` — native `<video>` elements, ±2 mounted around the active clip, adaptive quality, loops,
  captions, auto-next, download. Each mounted video owns an `AbortController` that removes its listeners.
- `core/conversation.ts` — replies, fullscreen comment cards and phone comment pages, through a `ReplySource`
  implemented by the X adapter.
- `core/window.ts` — mini player sizes, fullscreen, fit/fill, split, window presentation.
- `adapters/x/feed.ts` — sessions from the current timeline, Home mixers, related videos, search, shuffle, skipping
  the watch history.

`content/player-app.ts` wires these together with keyboard shortcuts, theme, the replies auto-scroll speed and the
phone remote. Wide windows show the post under the video and a side column with the Up next, Replies and History
tabs (Up next reads the loaded clips after the active one with `deck.neighbor`; its rows and the history's share
`media-list.ts`: rows keyed by clip, a menu built from the actions the platform declares, the hover preview). The
**X feed** tab (`home-feed.ts`) draws the reader's home timeline read with `HomeTimeline` (`extractHomePosts` in the
X adapter) and a post view with replies from the same reply source as the Replies tab. The header search
(`search.ts`) starts a `search` discovery feed. The player tools (`player-view/tools/`) add Smart Zoom, drawing and capture over the stage: `zoom.ts` applies
one transform to the active video and the drawing layer, `annotate.ts` keeps per-video drawings in picture
coordinates, `capture.ts` and `frame.ts` run the capture workshop, and `index.ts` routes the stage's pointer, wheel and
keyboard input between them. The math (framing limits, anchored zoom, regions, shape paths, undo history) is pure in
`packages/core/src/tools` and unit-tested. Cinema mode gives the stage the full width. Narrow windows stack the post and the tabs below the video and open a panel under a resizable split. Wide,
short mini-player windows keep the panel beside the video.

### Messages between contexts

All messages are described in `packages/protocol/src/runtime.ts` and `observer.ts` as discriminated unions and
parsed with Zod by their receiver. Senders are also checked (extension id, frame, `https://x.com` origin, popup URL,
helper tab job). The MAIN world never receives extension APIs and its messages are untrusted: clips go through
`acceptClips` (X media hosts only), operation ids through the client's allowlist.

### Service worker lifetime

The service worker keeps no state in memory that outlives a request: the tab connected to the phone remote is in
`chrome.storage.session`; helper-tab jobs only exist while their request keeps the worker alive. When Chrome stops
the worker during a long poll, the content script retries (it does not end the remote session). The browser test
`remote commands keep working after the service worker is stopped` stops it through the DevTools protocol.

## Relay, phone remote and screen

`apps/relay` is bundled by esbuild into a single dependency-free ES module (`dist/server.mjs`) next to `dist/public/`
(remote and screen builds, favicons and logos copied from `assets/brand`) and `windows-lan.ps1`. The portable ZIP
ships that folder as `remote/`, so `node remote/server.mjs --lan` works without pnpm or `node_modules`.
In the checkout, the same command goes through `remote/server.mjs`, a launcher for the built bundle in
`apps/relay/dist/`. The phone web app lives in `apps/remote/`.

Transports (see [PROTOCOL.md](PROTOCOL.md)): the desktop long-polls (with a key the relay issued), phones poll
every 1.2 s (unchanged lists and replies are left out of the answer), screens use Server-Sent Events with status polling as a fallback, and media are HTTP byte ranges.

Screens are served by the Adaptive Media Engine ([MEDIA-ENGINE.md](MEDIA-ENGINE.md)): the extension sends media
descriptors built by the adapter, the relay registers them under opaque ids, plans the best source for each screen
from its capabilities, failures and measured throughput, serves the bytes from a bounded RAM block cache fed by a
guarded upstream fetcher, prefetches the start of the next video, keeps every screen in sync with one shared clock,
and routes the sound to at most one screen. Several screens can play at once. The screen page runs one universal ES5
runtime on every browser (TVs, consoles, desktops); the ES2017 module only refines its capabilities and draws the
pairing QR code. Devices (phones and screens) can be renamed, remembered (screens, 30 days, hashes only on disk) and
revoked; the Connection Doctor shows what was really measured.

The phone remote is organized in views (Playback, Up next with topic search and History, Replies, Screens) behind a
bottom tab bar, with sheets for the post, the speed and the settings. The desktop reports its platform and
capabilities; the phone hides what the platform does not support. Inside `apps/remote/src`, communication
(`api.ts`, `commands.ts`, `pacing.ts`), state (`store.ts`, one snapshot from the relay plus connection facts) and
pure rules (`playback.ts`: position estimate, connection phase, polling backoff; `gestures.ts`: the touch pad) stay
separate from the components, which only derive what they show.

## Storage

Preferences use `scrollkit:*` keys in the x.com origin's `localStorage`. The watch history is mirrored in `chrome.storage.local` (`history:watched[:account]`). The
language is `scrollkit-language` in `chrome.storage.local` (extension) and in the relay origin's `localStorage`
(remote, screen). `packages/storage/src/indexed-db.ts` is the boundary for future large local data; nothing uses it
yet. Details and migration rules: [COMPATIBILITY.md](COMPATIBILITY.md).

## Design system

`packages/ui/src/tokens.css` holds the palette, type, spacing, radii, motion and layers of every surface, in dark and
light. See [DESIGN.md](DESIGN.md) for tokens, components and brand assets.

## Extension points for upcoming features

Nothing below is implemented; these are the places where each feature would plug in.

| Feature | Where it plugs in |
| --- | --- |
| Another platform | A new `packages/adapters/<id>` implementing the SDK contract ([ADAPTERS.md](ADAPTERS.md)). |
| Timestamped captures, blur, saved annotations | Frame capture and drawing ship in `player-view/tools/`; a timestamp or blur is a new step in `capture.ts`, saved drawings a store keyed by `contentKey()`. |
| Notes, collections, library, saved comments, reading queue | `storage/indexed-db.ts` stores keyed by `contentKey()` (platform-scoped ids). |
| Markdown export | Normalized `Publication` / `Comment` from the platform SDK. |
| Transcription, translation, summaries, local AI, semantic search | Caption cues from `core/captions.ts` and replies, processed in a worker. |
| Device names synced to the popup list | `/api/desktop/info` already returns `devices`; the popup shows counts and screen pairing today. |
| Chrome Side Panel | A new WXT entry point reusing the popup's React components. |
| HLS/DASH proxying, remux, transcoding | See the roadmap in [MEDIA-ENGINE.md](MEDIA-ENGINE.md#extension-points-and-roadmap). |
| Other browsers | WXT targets (`wxt build -b firefox`) once Document PiP and session storage are available there. |
