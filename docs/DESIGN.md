# Design system and brand assets

## Identity

- **ScrollKit — Control the feed.** Positioning: *A better way to watch, control and stream social video.*
- Matte black, graphite, off-white and neutral greys; thin borders; compact but airy proportions; flat surfaces with
  very light depth only where it helps (popovers, overlays on video).
- The three stacked cards with a play triangle are the official mark. The grey gradients of the mark are part of
  the logo; the interface itself uses no colored gradients. The exceptions are the ambient light, which takes its
  colors from the video itself, and the light theme's blue mark (`mark-blue.svg`) and wordmark.
- Accent (`--sk-accent`): white in the dark theme (monochrome), X's blue `#1D9BF0` in the light theme, for small
  details only — focus rings, the search field's ring, switches, the active tab, links, header icons and the video's
  progress. Surfaces stay neutral.
- Ice blue `#85B7D1` is a marketing accent (README banner, social preview) and never appears in the interface.
  Status and social colors stay semantic (connection, error, like, repost, bookmark, speed below/above 1×). A post
  action previews its color on hover (icon and a faint tint), then keeps it only while the state is real on X.

## Tokens

`packages/ui/src/tokens.css` is the single source for every surface. Tokens are prefixed `--sk-` and scoped to
`:root` (extension pages, relay pages) or `:host` (the player's Shadow DOM on x.com), so nothing leaks into the host
page.

| Group | Tokens |
| --- | --- |
| Palette | `background #0F0F0F`, `surface #161616`, `surface-elevated #1C1C1C` (menus), `control #1F1F1F`, `control-hover` / `selected #272727`, `border #2B2B2B`, `text #F1F1F1`, `text-secondary #ABABAB`, `text-muted #8F8F8F`, `action #F1F1F1` on `action-text #0F0F0F`, `accent`, `accent-hover`, `accent-text`, `accent-soft`, `video-accent` (light theme in the same file: X-like whites and blue-greys, `text #0F1419`) |
| Semantic | `success`, `danger`, `warning`, `like`, `repost`, `bookmark` (X's own pink, green and blue: a post's real state on X, and the hover preview of its action), `speed-slow`, `speed-fast` |
| Video | `video`, `video-bar`, `video-border`, `video-text`, `video-muted`, `video-track` — dark in every theme; in the light theme the windowed stage turns pale blue-grey with a white transport (fullscreen and presentation stay black) |
| Type | `font` (Inter when installed, then the system UI font), `font-mono`, sizes `text-xs`…`text-xl`, weights |
| Geometry | radii `xs`…`xl`, `control` (6px), `badge` (4px), `pill`; spacing `space-1`…`space-8`; `gutter` (24px page margin); control heights; `touch` (44px); icons `icon-sm`/`md`/`lg` (16/18/20px) |
| Motion | `ease`, `duration-fast/duration/duration-slow` (0 ms with `prefers-reduced-motion`) |
| Layers | `z-overlay`, `z-controls`, `z-popover`, `z-toast` |

Themes: dark (default), light (`data-theme="light"` on the root or the shadow host) and system (each surface
resolves `prefers-color-scheme` and sets `data-theme`). The external screen writes its colors as literals because
some TV browsers predate CSS custom properties.

No web font is shipped: Inter is used when it is installed, otherwise the platform's UI font.

## Components

| Surface | Implementation | Notes |
| --- | --- | --- |
| Popup | React (`apps/extension/src/entrypoints/popup`) | Primary white action, rows for mini player / mobile remote / external screen; each relay row opens its own page with a back bar, so the popup never scrolls (Chrome caps it at 600px) |
| Player and mini player | Vanilla TypeScript in a Shadow DOM (`apps/extension/src/player-view`) | Updated at media rate and moved into Document Picture-in-Picture; markup helpers in `markup.ts`. Wide: flat header, stage with its transport, post under the stage, side column with Up next / Replies / History tabs. Narrow and mini player: the same regions stacked, the panel area collapsible |
| Post under the stage | `template.ts`, `player.css` | Author row (avatar opening the profile card, name, verified mark, `@handle · place · date`) with the X actions on the right: like / repost / bookmark as one segmented control, then copy link and Open on X. The text below in a flat description card (two lines, the whole card expands it) |
| Profile card | `profile.ts` | Shared by the post author and reply authors: banner (or the photo washed into color when there is none), photo over its edge, View profile, names, bio, facts (where X places the account, profile location, join date, connection source), following and followers |
| Check marks | `profile.ts` (`verifiedMark`), `--sk-verified*` tokens | X's own colors: a filled rosette with a white tick, blue for people, gold for organizations, grey for governments |
| Translate | `translate.ts` | A quiet text button under text in another language ("Translate", then "Translated · original language · Show original"); the browser's on-device translator, with its download progress; a failure says so and offers to try again, with a Google Translate link as a last resort |
| Ambient light | `ambient.ts` | Cinema mode, and the default view when **Ambient light** is on, inside the stage: the bars beside the picture take its colors (the whole picture scaled to cover the stage, blurred until only color remains, dimmed; brighter and softer in the light theme). One tiny canvas, frames blended over time, no pixel read back; nothing outside the stage is tinted |
| Header | `template.ts`, `search.ts` | YouTube-like: a round back arrow and the mark with the name on the left, the search capsule centered over the stage (filled, ring and halo while typing, a round submit button once there is text, a square `/` key hint, recent searches as a listbox), then Random feed as a soft chip, the phone remote (a status dot on the icon's corner only when a phone is linked) and the settings |
| Description panel | `template.ts`, `player.ts` | **Show more** opens the whole post in a panel over the side column (author, full text, Translate); over the right of the stage in cinema, a bottom sheet in narrow windows. The stage never resizes |
| X feed | `home-feed.ts` | A narrow X column: avatar, name, handle and age, text (ten lines), photos and videos in X's grids, quoted post, then replies, reposts, like, bookmark and Open on X. The bubble opens a post view (the post unclamped, then its replies) in the same panel |
| Hover preview | `media-list.ts` | A mouse resting on a thumbnail plays a few muted seconds in place, with a thin progress line |
| Skeletons | `player.css` | Loading shows the shape of what comes: placeholder rows (Up next, X feed, replies), the post row and the transport while a feed or a search loads; one soft sweep moves across every placeholder |
| Player tools | `player-view/tools/`, `player.css` | One tools button in the transport (zoom, capture, draw, with their keys). Over the picture: the zoom level top right (a small map of the picture with the visible area, −, level, +, ⟲) and the drawing bar top left; both are graphite in the dark theme and white in the light one, like the stage arrows, and fade with the fullscreen controls. The capture workshop covers the stage: a title bar, the frozen frame on black with a white selection (handles, a dimmed outside, its size in source pixels), then the scope, Cancel, Download and a primary Copy. Narrow stages hide the map, wrap the drawing bar and move the level under it |
| Popovers | `packages/ui/src/overlays.ts` (Floating UI) | Settings, speed, quality, mini player size, auto-scroll speed, shortcuts, profile card |
| Press and hold | `packages/ui/src/hold.ts` | ½× / 2× hold on desktop and phone; releases on pointerup, pointercancel, blur and focus loss |
| Phone remote | React + Zustand (`apps/remote`) | Flat matte surfaces on the shared tokens (dark and light, system by default). Header: session chip (computer or the named screens, status dot), mark, settings. Bottom tab bar Playback / Up next / Replies / Screens, a mini player above it outside Playback. Playback: now-playing row (opens the post sheet), progress bar, post actions, then Controls or Touch pad (segmented, remembered). Bottom sheets on the native `<dialog>` (grip, drag down or tap outside to close). Sliders are 44px rows (tap anywhere, drag with pointer capture). Social colors only for the state X confirmed. Landscape: post on the left, controls on the right |
| External screen | Vanilla + ES5 bootstrap (`apps/screen`) | Large type, high-contrast overlays, TV-safe CSS |
| Icons | Lucide (`lucide-static`) through `packages/ui/src/icons.ts`; `LucideIcon` for React | No emoji as functional icons |

Flat by default: regions are separated by spacing, then by a hairline (`border-subtle`) only when needed. Graphite
fills are kept for hover, selection, menus, grouped actions and the video transport.

Shapes: slightly rounded rectangles; capsules only for the search field and the Random feed chip. Compact controls (transport, toolbar buttons, menu rows) use
`radius-control`; 36–44px buttons, list rows and thumbnails `radius-md`; the video stage and menus `radius-lg`;
small labels (`Author`, counts) `radius-badge`. Icon-only buttons are squares. Circles stay for avatars, status dots,
switch thumbs and slider handles; pills only for switch tracks. Tabs are underlined; switches carry their state by
position and track, not color alone. Replies carry the same actions as the post (like, repost, bookmark with their counts, reply on X) as quiet ghost buttons that take the action's color on hover.

Video rows (Up next, History) share one design: a 16:9 thumbnail (vertical and square videos shown whole on the video
black, like on the stage), the duration in a small dark badge only when the platform sends it, the post text as a
two-line title, the author, then one line of details (post age or watch time, the reader's likes and bookmarks in
their X colors). The video on screen is marked on its thumbnail, not by a fill. A `…` button in the row's corner
appears on hover, keyboard focus and while its menu is open (always on touch screens); its menu groups the post
actions, then links, then removal, separated by hairlines. Loading shows placeholder rows (a full column while a feed is still empty).

Interactive states change the fill only, never the size: hover (`control-hover`; on the transport a lit fill with a
hairline, a brighter icon that lifts slightly and settles when pressed), pressed (`control-active`), selected (`aria-pressed`/`aria-expanded`), `:focus-visible` outline using
`--sk-focus` (light on the video in both themes), disabled (opacity), busy (`aria-busy`). Transitions use
`duration-fast` and stop with reduced motion. Touch targets are at least 44px on the phone remote.

## Brand assets

The final assets are versioned in `assets/brand/` and used as they are (never redrawn). SVG texts are already
converted to paths, so no font is needed to render them.

| Path | Use |
| --- | --- |
| `assets/brand/logo/scrollkit-mark.svg` | Main symbol (transparent). Embedded in the player, launcher and popup; served by the relay as `/scrollkit-mark.svg`. |
| `assets/brand/logo/scrollkit-horizontal-dark.svg` / `-light.svg` | Logo + name for dark / light backgrounds (the suffix names the background). Player header, popup header, relay `/scrollkit-logo.svg`. |
| `assets/brand/logo/scrollkit-lockup-*.svg` | Logo + name + tagline. |
| `assets/brand/logo/mark-*.svg`, `app-icon-*.svg` (+ PNG exports) | Variants: gradient, flat, outline, dark; rounded app icons. |
| `assets/brand/icons/icon{16,32,48,64,128,256,512,1024}.png` | Exact-size exports. 16/32/48/128 are copied into the extension build by `wxt.config.ts`; small sizes are simplified on purpose. |
| `assets/brand/icons/favicon.svg`, `favicon.ico` | Favicon of the phone remote and the external screen (`/favicon.svg`, `/favicon.ico`). |
| `assets/brand/banners/readme-ice.png` (+ `@2x`, monochrome, SVG) | README banner 1600×600 (3200×1200). |
| `assets/brand/social/github-preview-ice.png` (+ monochrome, SVG) | GitHub social preview 1280×640. |
| `assets/brand/social/github-avatar.png` | Square avatar 512×512. |

Runtime copies are made at build time, never duplicated in the repository: WXT copies the four extension icons,
`tools/vite-brand-assets.ts` emits the relay favicons and logos. `tools/verify-artifacts.mjs` checks that shipped
icons and favicons are byte-identical to `assets/brand`, that icons have their exact pixel size and that no
marketing artwork ends up in the extension.

## Screenshots

`assets/screenshots/{extension,desktop,mobile,screen}/` are rendered from the real builds by `pnpm screenshots`
(`tests/screenshots/capture.spec.ts`): the e2e extension in Chromium, the relay in-process, a synthetic x.com with
fictional accounts, generated clips (`tools/make-demo-media.mjs`, MIT) and generated avatars. Mini-player layouts
are rendered in a tab at mini-player dimensions, because headless Chromium does not open Document
Picture-in-Picture (the same stylesheet applies inside the floating window).

Set `SCROLLKIT_SCREENSHOTS=<folder>` to render elsewhere while iterating.
