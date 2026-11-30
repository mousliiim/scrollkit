# Adaptive Media Engine

How ScrollKit plays a video from a social platform on other devices (a TV, a console, another computer, a tablet)
without an app on them: the local relay knows the real media, plans the best way for each receiver to play it, and
serves the bytes through opaque identifiers authorized per receiver.

## Flow

```
 Desktop browser (extension)                 Local relay (Node, port 4781)                    Receivers (/screen)
 ───────────────────────────                 ─────────────────────────────                    ───────────────────
 Platform adapter (X)                        Desktop auth (key) ── Device registry ── Pairing
   clip ─► MediaDescriptor ──poll (key)───►  Media registry: opaque media/source ids, grants, epochs
   (current, next, previous)                     │
                                             Playback Planner (per receiver) ◄── capabilities, failures,
                                                 │                                 quality mode, throughput
                                             Snapshot (epoch, seq, sources)  ──SSE / polling──►  Universal runtime (ES5)
                                                                                                  ├ capability detection
                                             Media delivery /api/media/<m>/<s> ◄──HTTP ranges──  ├ playback state machine
                                               ├ block cache (LRU, RAM)                          ├ shared clock (sync)
                                               ├ prefetch (next media, moov)                     └ reports ──► relay
                                               └ guarded upstream (HTTPS, public IPs only) ──► platform CDN
```

The control plane (commands, sessions, snapshots) is HTTP long polling for the desktop, polling for phones and
Server-Sent Events (with polling as a fallback) for screens. The media plane is plain HTTP byte ranges. The
diagnostics plane is a read-only JSON view (`/api/diagnostics`, `/api/desktop/diagnostics`) plus each screen's
local panel.

## Modules

| Responsibility | Module | Notes |
| --- | --- | --- |
| Media descriptors, delivery policies | `packages/platform-sdk/src/delivery.ts` | `MediaDescriptor`, `MediaVariant`, `PlatformDelivery`, `createPlatformDelivery`, `mediaDescriptorProblems`. No dependency. |
| X media | `packages/adapters/x/src/delivery.ts` (`@scrollkit/adapter-x/delivery`) | `xDelivery` (video.twimg.com, `.mp4` progressive, `.m3u8` HLS), `xMediaDescriptor(clip)` (sizes and codec hints from URL paths, bitrates from X). |
| Wire contracts | `packages/protocol/src/engine.ts`, `screen.ts`, `probes.ts` | Desktop media block, receiver capabilities, receiver reports, quality modes, snapshots v2. Zod-free; `probes.ts` is ES5 (shared with the runtime). |
| Playback Planner, Quality Controller, throughput, backoff | `packages/core/src/media/` (`@scrollkit/core/media`) | Pure and deterministic; no DOM, no Node API. |
| Synchronization clock | `packages/core/src/screen-clock.ts` (`@scrollkit/core/screen-clock`) | ES5 style; the only sync engine, used by every receiver. |
| Media registry | `apps/relay/src/media/registry.ts` | Opaque ids, grants, epochs, expiry, bounded. |
| Upstream guard | `apps/relay/src/media/upstream.ts`, `address.ts` | HTTPS only, validated DNS answers inside the socket lookup, peer check, no redirects, keep-alive. |
| Byte ranges | `apps/relay/src/media/range.ts` | Single ranges, suffix, open, `If-Range`, upstream `Content-Range` validation. |
| Cache and upstream scheduling | `apps/relay/src/media/cache.ts` | Blocks, spans, dedupe, priorities P0–P4, preemption, validators, budget. |
| Delivery | `apps/relay/src/media/delivery.ts` | `GET`/`HEAD /api/media/<media>/<source>`; backpressure, read-ahead, limits, timeouts. |
| Prefetch | `apps/relay/src/media/prefetch.ts`, `mp4.ts` | Start of the next/previous media, MP4 `moov` at the end. |
| Receivers: planning, snapshots, audio, reports | `apps/relay/src/screens.ts` | One event stream per receiver, plan memo, audio ownership. |
| Devices, pairing, remembered screens | `apps/relay/src/devices.ts`, `store.ts` | Phones and screens; token hashes; optional persistence. |
| Desktop authentication | `apps/relay/src/desktop-auth.ts` | Desktop key (trust on first use, then approval code). |
| Diagnostics | `apps/relay/src/diagnostics.ts` | Connection Doctor data (no secrets). |
| Receiver runtime | `apps/screen/src/boot.ts` + `src/runtime/*` | ES5, every browser. `main.ts` (ES module) only refines capabilities with MediaCapabilities and draws the pairing QR code. |
| Device management, Connection Doctor UI | `apps/remote/src/components/DevicesPanel.tsx`, `DoctorPanel.tsx`; popup | |

## Media lifecycle

1. The X adapter describes the active clip, the next and the previous one (`xMediaDescriptor`): every MP4 rendition
   with its size (`/vid/avc1/720x1280/`), bitrate (from X) and a codec hint (`avc1`, `hevc`), plus the HLS master
   when X provides one. Restricted posts (protected, withheld, exclusive) are `external: 'forbidden'`.
2. The extension sends these descriptors in its long poll. The relay validates the shape
   (`wireDescriptor`) and every URL against the platform's `PlatformDelivery`; refused variants disappear.
3. The registry gives the media an unpredictable id (96 bits) and each rendition an unpredictable source id (64
   bits), stable for the desktop session ("epoch"). URLs never leave the relay.
4. For each receiver, the planner orders the renditions; the snapshot lists them as relay paths in that order and
   grants the media to that receiver. Without a grant, `/api/media/...` answers 403.
5. The receiver plays the first source, falls back along the list when needed, and reports what happened.
6. When the player closes, the remote is disabled, the session times out or a device is revoked, the epoch ends:
   ids, grants, cached bytes and prefetches of that session disappear and running transfers are closed.

## Capability negotiation

The runtime detects, cheaply and synchronously when the page opens (no benchmark):

- `canPlayType` for a fixed list of probes (`packages/protocol/src/probes.ts`): MP4 H.264 (High and Baseline),
  HEVC, AV1, VP9, WebM VP8/VP9, plain MP4/WebM and HLS. `probably` → supported, `maybe` → unknown for codec
  strings (supported for container-only probes), empty → unsupported;
- MediaSource presence, whether `playbackRate` can be changed, EventSource, fetch, XHR, WebSocket, fullscreen,
  `requestVideoFrameCallback`, `getVideoPlaybackQuality`, a monotonic clock;
- display size and pixel ratio; `saveData` and a rounded downlink when the browser exposes them.

On modern browsers the ES module asks `MediaCapabilities.decodingInfo` about the probes that are still `unknown`
and sends the refined profile. The profile goes to `POST /api/screen/hello`, is parsed with
`receiverCapabilities()` (bounded, fixed keys, no free text except an approximate browser label derived by the relay
from the User-Agent) and only steers planning: it never grants anything.

Real playback then has the last word: the first decoded frame of a source marks its probe `confirmed`; a decoding
failure of a source whose codec was declared or inferred marks the probe `failed` for that receiver. A positive
`canPlayType` is never taken as a guarantee.

## Playback Planner

`planPlayback()` (`packages/core/src/media/planner.ts`) is deterministic. For one descriptor and one receiver:

1. Restricted media → `unavailable` (`restricted`).
2. Each variant gets a compatibility: `yes` (supported or confirmed probe with a declared or inferred codec),
   `maybe` (unknown, or a container-only probe), `no` (unsupported, failed, or a delivery the relay cannot serve).
   Variants that already failed on this receiver for this media are removed. An inferred H.264 profile is still
   eligible for a playback attempt when the receiver supports MP4 or identifies itself as a TV. A TV can try a
   plain MP4 even when its browser's format probes are negative.
3. Nothing left → `unsupported` with `codec-unsupported`, `delivery-unsupported` or `all-failed`: the screen shows a
   clear message and the desktop keeps playing.
4. Otherwise `direct` play, ordered: `yes` before `maybe`, progressive before HLS; inside a group, the best rendition
   under the target first, then smaller ones (descending), then larger ones, then unknown sizes.

Targets per quality mode:

| Mode | Target (short side) |
| --- | --- |
| Auto | the display's short side × pixel ratio × 1.1, lowered by the Quality Controller's ceiling and by throughput (bitrate ≤ 75 % of the measured throughput) |
| Original, Quality first | no limit |
| Data saver | 360 (and `saveData` in Auto caps at 480) |
| Compatibility first | 480 |

Automatic mode on recognized TVs prefers original H.264 MP4 renditions and starts with a target of up to 720p.
Compatibility first also prefers H.264 MP4. Other eligible renditions remain available as fallbacks.

Remux and transcoding are not shipped (see the roadmap): the planner never pretends a conversion exists.

### Quality Controller

Progressive MP4 cannot switch quality inside a video without a reload, so the controller (per receiver, Auto mode
only) moves a resolution ceiling applied to the next media. It steps down one rung quickly after real trouble
(buffering above 8 % of playing time, two stalls, more than 15 % dropped frames), and steps up one rung only after
two clean media, at least 15 s after the last change, and when throughput exceeds 1.6× the next rung's typical
bitrate. During a video, the runtime only changes source when the current one buffers for more than 4 s and a
smaller source exists.

Throughput comes from measurements, never from guesses: the relay's upstream fetches (CDN → relay), uncached
deliveries (relay → receiver) and the receiver's own probe of the relay link (`GET /api/screen/probe`, 256 KiB,
at most every 4 s, run every 3 minutes). The smallest known value wins.

## Delivery, ranges and cache

`GET|HEAD /api/media/<media>/<source>` (screen cookie + grant, or a source-bound ticket + grant on native retry):

- single byte ranges with `206`, `Content-Range`, `Content-Length`, `Accept-Ranges: bytes`; open (`bytes=N-`) and
  suffix (`bytes=-N`) ranges; `416` with `Content-Range: bytes */size` past the end;
- several ranges in one header, or an invalid header: ignored, the whole body is sent with `200` (RFC 9110 allows
  it; media elements never ask for several ranges);
- `If-Range` with the relay's opaque strong ETag (`"sk-…"`, derived from the upstream ETag and the source id) or
  the exact `Last-Modified`; a mismatch sends the whole body;
- `Content-Type` from the descriptor's container; `nosniff`, `no-store`.

Bytes come from the block cache (`cache.ts`): 128 KiB blocks, fetched upstream in spans of up to 16 contiguous
missing blocks (one HTTP range of 2 MiB), each block delivered as soon as it is complete. While a request streams,
the next 8 blocks are requested ahead, and only while the receiver keeps reading (backpressure: the relay waits
for `drain`). Closing the connection stops that request; blocks other requests wait for keep coming.

| Setting | Value |
| --- | --- |
| Memory budget | 96 MiB (LRU by block), 48 MiB per source |
| Disk cache | none |
| Upstream slots | 6, of which at most 2 speculative |
| Transfers | 4 per receiver, 32 overall; idle timeout 20 s, 30 min per transfer |
| Sources that ignore ranges | read once from the start, split into blocks, up to 64 MiB |

The cache key is the epoch plus the upstream URL: receivers of the same session share bytes (one download for
several screens), never across sessions. A change of ETag, Last-Modified or size invalidates the source instead of
mixing versions. Descriptors marked `cache: 'none'` are streamed without keeping blocks.

## Prefetch

When the desktop reports the next (and previous) media, the relay computes, for each online receiver, the source
its plan would start with, and warms the cache with the first 8 blocks (1 MiB) at P2 (next) or P3 (previous). If
the head of an MP4 shows `mdat` before `moov` (index at the end), the blocks holding the last MiB are fetched too.
Whole videos are never prefetched. Prefetches use at most 2 upstream slots, are aborted when a current-media reader
needs the slot (preemption), when the probable next media changes, and when the session ends. Diagnostics report
prefetched bytes and the part that was actually used.

## Synchronization

The desktop player is the authority. The relay distributes its state; screens follow and never drive it.

- Snapshots carry `epoch` (desktop session) and `seq` (per publish); a receiver ignores anything not newer than what
  it applied, except right after reconnecting.
- `age` = time since the desktop sampled its state, when the relay built the snapshot; `now` = the relay's
  monotonic clock at that moment. The runtime estimates the offset between the relay's clock and its own NTP-style
  (sample with the smallest round trip among the last 8 control requests) and computes how old the sample is when it
  applies it. Before the first estimate it uses half the measured round trip.
- Two modes, chosen from the audio route of each snapshot:
  - **follow** (sound on the computer, not muted): the picture must match the sound. `screenClock()` ignores a drift
    under 0.12 s, nudges `playbackRate` by at most ±4.5 % in 2 % steps held at least 2 s (`nudgedRate`), and seeks
    beyond 1.25 s (2 s for browsers that cannot change their rate). A drift seek aims ahead by this screen's measured
    seek cost and is not repeated within 8 s unless the drift exceeds 4 s. The desktop reports `stalled` while it
    buffers; screens follow after 360 ms only, so short hiccups do not pause every screen.
  - **free** (sound on this screen, on another one, or nowhere): the screen takes the desktop's position when a media
    starts and on explicit seeks (`jump`), follows pause and the chosen speed, and otherwise plays at its own pace.
    After buffering it resumes where it stopped (no catch-up seek or speed-up). With auto-next, when the desktop
    leaves a clip that reached its end, the screen finishes its own clip first (at most 30 s more), then starts the
    next one from its beginning; any other media change (manual next) applies at once.
- Why: each seek empties a TV decoder (≈0.9 s on the LG webOS TV tested). Catching up after a stall with a seek
  caused the next stall, a loop seen as repeated stalls and hard seeks, and the quality ladder stepped down clip
  after clip although the link measured 66 Mbit/s. The simulated pipeline in `apps/screen/test/tv-sync.test.ts`
  reproduces the mechanism.
- Paused frames stay within 0.16 s in follow mode. Loops wrap the drift around the duration.
- Buffering is a still picture: `readyState < 3` while `currentTime` does not move (some TVs report 2 while
  playing). Buffering that starts within 2.5 s of a seek or a load is counted as a `seekStall` (diagnostics only):
  it never feeds the Quality Controller nor the 4 s source fallback (8 s for it).

## Receiver runtime and fallbacks

One runtime runs everywhere. The ES module only refines capabilities. Keep `apps/screen/src/boot.ts`,
`apps/screen/src/runtime/*`, `packages/core/src/screen-clock.ts` and `packages/protocol/src/probes.ts`
compatible with the ES5 build. Use `var`, functions and the global `isFinite`. esbuild lowers arrow functions and
optional chaining. It rejects `const`, `let`, destructuring, spread and classes for this target.
Keep `packages/protocol/src/media.ts`, `screen.ts` and `constants.ts` free of Zod.

Each media ID has one generation with states `idle`, `loading`, `playing`, `paused`, `buffering`, `recovering`,
`switching`, `unsupported`, `error`, `blocked` and `disconnected`.

- A media error is classified with a `HEAD` of its source: 401/403 → `unauthorized` (stop, explain);
  410 → `expired`, 404 → `unavailable` (next source); 409/429/5xx/network → retried twice with exponential
  backoff and jitter (0.6 s, 1.2 s), then the next source. A 200/206 confirms that the page has access to the media.
  The runtime retries the same file with a ticket in the URL for native media stacks that omit the page cookie.
  Once a ticket made a source play, the screen asks for a ticket before opening each later source (no failed
  request per clip). If the native retry also fails, the runtime advances to the next source.
- A network failure of the last source is not reported as a bad file: the runtime retries every source in rounds
  (backoff up to 15 s); after 3 rounds it shows a Wi-Fi message and keeps retrying. The panel shows the HTML media error
  and the status of the page's HEAD request. Every abandoned source is reported and the relay re-plans without it.
- A snapshot that lists the original source again never reloads it once a fallback plays (regression B6).
- Autoplay: when sound is refused without a gesture, the runtime plays muted and asks for a press; when even muted
  playback is refused, it shows "Start video".

## Audio coordination

Modes: sound on the computer, on one selected screen, or nowhere (the desktop is muted). A screen owns the sound only
when the person asked for it (button on the screen, or "Move sound here" on the phone) **and** the screen reports
that it really plays sound (unmuted, playing, not blocked). The desktop mutes itself only then. Asking on another
screen releases the previous one. When the owner goes offline (no event stream, no request for 15 s) or is revoked,
the sound comes back to the desktop at its next poll.

## Sessions, pairing and devices

- Phones pair with the 6-digit code shown in the popup (single use: it rotates after a pairing and every 10
  minutes; 5 failures per minute per address, 30 overall). Session: HttpOnly SameSite=Strict cookie, 4 h.
- Screens show a code (3 minutes, single use, unique among pending codes) that a paired phone or the popup approves
  (10 failures per minute per address). A QR code next to it opens the remote with the code filled in; it holds the
  local address and that short-lived code only.
- A screen session lasts 4 h, or 30 days when "remembered". Remembered screens survive relay restarts: the relay
  stores the SHA-256 hash of their token (never the token) in its state file. Revoking removes the device, its
  grants, its streams and its transfers.
- Limits: 32 phones, 8 screens, 24 pending codes, 16 event streams.
- Turning off the mobile remote in the popup revokes every device, remembered screens included, and changes the
  pairing code.

## Connection recovery

| Situation | Behaviour |
| --- | --- |
| Event stream silent > 9.5 s or broken | closed, reopened with exponential backoff and jitter (1 s → 30 s); status polling meanwhile |
| No snapshot for 9 s | the screen pauses and shows "Reconnecting to ScrollKit…" (never a fake connected state) |
| Relay restarted | remembered screens reconnect by themselves; others show a new code; the clock offset is measured again |
| Computer changed network (new IP) | the relay re-reads its addresses every 5 s and accepts the new one; devices must open the new address. The popup keeps the address verified at start: restart the remote to verify and show the new one (on Windows/WSL the firewall rule and forward are also tied to the old address) |
| Service worker stopped | the content script retries after 250 ms (unchanged) |
| Desktop key unknown (new relay state) | the extension claims a new key; if the relay knows another browser, the popup asks for the approval code the relay prints |
| Source failing | bounded retries, then the next source, then an explicit message |

## Diagnostics (Connection Doctor)

`GET /api/diagnostics` (paired phone) and `/api/desktop/diagnostics` (extension) return the relay version,
protocol, platform, LAN state (and WSL mode, Windows address, firewall rule when known), cache and prefetch
counters, upstream throughput and errors, and per screen: runtime and protocol, connection (SSE or polling), display,
probes and learned results, quality mode and ceiling, the plan and its reason, the source playing, startup time,
buffering, stalls, hard seeks, drift, RTT, link and delivery throughput, dropped frames, cache hits, fallbacks, last
error and audio state. Unknown values are `null` and shown as "unavailable". The phone can export this JSON; it holds
no pairing code, key, cookie or media URL. Each screen also shows its own measurements (press `i`, or the
Diagnostics button).

## Security rules (summary)

See [SECURITY-AUDIT.md](SECURITY-AUDIT.md) for the threat analysis. In short: receivers never name a URL; the relay
only fetches allowlisted HTTPS URLs from public addresses; ids are not authorizations; everything is bounded (bodies,
lists, queues, streams, transfers, cache, request rate per LAN address); secrets are random, stored hashed and never
logged; LAN access stays opt-in (`--lan`), with optional HTTPS on port 4782 when the person has a certificate their
devices trust.

## Extension points and roadmap

| Item | Status | Where it plugs in |
| --- | --- | --- |
| A new platform | Ready | An adapter provides `MediaDescriptor`s and a `PlatformDelivery` (see [ADAPTERS.md](ADAPTERS.md)); the relay registers the policy in `createRemoteServer({ platforms })`. No streaming code is needed in the adapter. |
| HLS through the relay | Not implemented | Descriptors, policies (`xDelivery` allows `.m3u8` and segments) and the planner (`hls` probe, ordered after progressive) are ready. Missing: a playlist rewriter that registers every child URI (segments, init segments, renditions, subtitles) as opaque sources after checking it with `PlatformDelivery.segment`, then `'hls'` in `RELAY_DELIVERIES` (`server.ts`). |
| DASH | Not implemented | Same path as HLS; would need an MSE player in the modern runtime only. |
| Remux (container change without re-encoding) | Not implemented | A provider would turn a planned `unsupported` with compatible codecs into a relay-side stream. It requires FFmpeg or an in-process MP4 muxer; neither ships, and none could be validated during development (FFmpeg was not available). |
| Transcoding | Not implemented | Same interface as remux, opt-in only, with CPU/memory/time/concurrency limits, argument allowlists, no shell, and no binary downloaded by ScrollKit. |
| WebRTC | Not planned by default | Only for true real-time capture; the engine plays original media over HTTP. |
| mDNS / local host name | Not implemented | The IP link and the QR code remain the supported methods. |
| Disk cache | Not implemented | Deliberately off (privacy, wear); the RAM budget covers scrolling sessions. |
