# Security audit

Scope: extension (all contexts), relay, phone remote, external screen, installers, CI, dependencies.
Method: code review of every boundary, automated tests (`apps/relay/test/security.test.ts`,
`packages/protocol/test/*.test.ts`, `packages/platform-sdk/test`, browser tests) and `pnpm audit --prod`.
Reviews: engineering modernization (2026-11-27), ScrollKit redesign and platform SDK (2026-11-28), Adaptive Media
Engine (2026-11-28, `apps/relay/test/engine.test.ts`, `media-units.test.ts`, `tls.test.ts`).

## Trust boundaries

| Boundary | Untrusted side | Control |
| --- | --- | --- |
| x.com page → content script (`window.postMessage`) | any script on x.com | Zod schema (`timelineMessage`, `bookmarkObservation`), `source === window`, `origin === https://x.com`; clips through `acceptClips` (X CDN hosts, label pattern, bounded text, ≤ 300); operation ids through the client allowlist (the page can only suggest an id for an allowlisted operation). |
| Content scripts / popup → service worker | content scripts of x.com tabs | Sender extension id, frame 0, `https://x.com` origin; remote enable only from the popup URL; window fullscreen and polling only for the tab the user connected; Zod schemas for every message. |
| Helper tabs → service worker | X search / post pages | Results accepted only from the job's own tab, frame 0, `/search` or `/status/<id>` URL; clips re-validated. |
| Network → relay | LAN devices, local processes, web pages | Loopback by default; `--lan` only private IPv4 peers; Host allowlist (DNS rebinding); desktop API: loopback + custom header + extension Origin + desktop key issued by the relay; JSON content type (no CORS preflight answered) and same-origin POSTs (CSRF); body limits; 8 s request/headers timeout; request budget per LAN address; 256 connections; command queue bound. |
| Relay → phone | phone browser | Only sanitized state (no media URLs, no X credentials). HttpOnly SameSite=Strict session cookie, 4 h, 32 sessions max. |
| Relay → screen | TV/console browser | Read-only sanitized playback; media through opaque ids granted per screen and per session (no upstream URL reaches a screen); restricted posts excluded; SSE backlog bounded per screen. A paired screen can obtain a signed ticket for a native media retry. The ticket works only for the granted rendition of the current video, from the same peer address, relay host and scheme, while the pairing and ticket are valid. Screen capabilities and reports are untrusted hints, parsed into bounded shapes, never authorizations. |
| Relay → platform CDN | the network (DNS, CDN answers) | Per-platform delivery policy (exact HTTPS host, default port, path rule, trimmed query); DNS answers filtered inside the socket lookup (public unicast only, IPv4/IPv6/mapped/NAT64/6to4); peer checked again; no redirects; content type, `Content-Range`, sizes and validators checked; transfers bounded and cancelled. |
| Pages served by the relay | — | CSP `default-src 'self'`, `frame-ancestors 'none'`, `nosniff`, `no-referrer`, `no-store`; all dynamic text written with `textContent`/React escaping. |

X credentials never leave the desktop browser: the extension calls X with the browser's own session (`ct0` CSRF
cookie read from the page, `credentials: same-origin/include`); nothing is stored by the extension and nothing is
sent to the relay, the phone or the screen.

## Findings and changes

| # | Finding | Severity | Change |
| --- | --- | --- | --- |
| S1 | Pairing brute force was limited per address only (5/min); many LAN addresses could share the 10⁶ space. | Low (LAN only, 4 h code) | Global budget of 30 failures/min added (`pairing-limiter.ts`), tested. |
| S2 | Expired phone sessions stayed in memory until displaced. | Info | Removed on use. |
| S3 | Runtime messages were checked field by field in several places. | Info (defense in depth) | Central Zod schemas per channel; unknown shapes are ignored. Tests in `contracts.test.ts`. |
| S4 | The relay's screen media input was trusted after one sanitization step. | Info | `relayScreenMedia` re-validates its input; the screen validates relay snapshots and only loads relay paths. |
| S5 | A changed installer could copy stray files (e.g. `__MACOSX`) into the extension folder, which Chrome then refuses to load. | Low (availability) | Explicit allowlist in `packaging/setup/install-windows.ps1`; `verify-artifacts` checks it covers the build. |
| S6 | No remote code: verified that no bundle or page loads scripts from another origin (popup and relay pages checked in `verify-artifacts`; MV3 CSP applies to extension pages). | — | Check added. |

### ScrollKit redesign and platform SDK (2026-11-28)

| # | Finding or change | Severity | Change |
| --- | --- | --- | --- |
| S7 | `release.yml` interpolated the `confirm` input into a shell script. Only maintainers can dispatch it, but the pattern allows command injection. | Low | The input goes through an environment variable. |
| S8 | Multi-platform groundwork could widen media access ("accept any CDN"). | Design | Per-platform `MediaPolicy` (exact HTTPS hosts, no credentials, default port) with a contract test; the relay keeps its X-only MP4 allowlist; no permission or host was added. |
| S9 | The phone now receives the post summary (text, display name, date, public counts) and thumbnail/avatar addresses. | Info | Bounded (1000 / 80 characters), rendered as text by React; image addresses limited to public thumbnail and profile paths of `pbs.twimg.com` (`remoteThumbnail`, `screenAvatar`, access parameters stripped); the remote page CSP allows images from that host only. No video URL, cookie or token is sent to phones. |
| S10 | New relay files (favicons, logos). | Info | Served from the in-memory asset table with their image type, `nosniff`, the page CSP and the Host check; tested. |
| S11 | Desktop info exposes the number of paired phones and the screen state. | Info | Desktop routes only (loopback, desktop header, extension Origin); tested. |
| S12 | The popup reads the active tab's URL. | Info | Only through `activeTab` when the user opens the popup; used locally to name the platform. |
| S13 | Icons in the page (launcher, video button) and the player are SVG data URLs. | Info | Constant files from `assets/brand`, loaded through `<img>` (scripts in SVG never run in `<img>`); gradient ids cannot collide with the page. |

| S14 | The remote launchers download Node.js when it is missing. | Low | Only after the user accepts; HTTPS from `nodejs.org`, version from the official index (LTS ≥ 22), archive checked against the official `SHASUMS256.txt` (integrity, not a signature check), installed in the user's folder without elevation. |
| S15 | A content script could lose the remote session when the service worker restarted; a relay outage gave no feedback in the popup. | Info (availability) | Retries (B2); the popup explains how to start the relay and reconnects by itself (polls `status`/`enable` every 2.5 s only while that panel is shown). |

| S16 | Windows registers `scrollkit://start-remote` (per user) so the popup can start the remote. | Low | The handler runs the local launcher with fixed arguments and ignores the address; Chrome asks before opening it. A web page can also ask Chrome to open it (the person confirms); the effect is starting the relay, which still requires the pairing code shown only in the popup. |
| S17 | The relay tells the desktop which folder its launcher is in. | Info | Desktop route only (loopback, desktop header, extension Origin); bounded, control characters rejected; stored locally by the popup to guide the next start. |

### Adaptive Media Engine (2026-11-28)

Threats considered: forged messages, guessed codes, arbitrary URLs, SSRF, DNS rebinding, CSRF, XSS, path traversal,
Host header attacks, denial of service (connections, memory, downloads), token leaks, vulnerable dependencies.

| # | Finding or change | Severity | Change |
| --- | --- | --- | --- |
| S18 | Any connected screen could ask the relay for any `video.twimg.com` MP4 (`/api/screen/media?url=`), and screens saw the CDN URLs. | Medium (an authorized screen only, allowlisted host) | Removed (410). Media registry with unpredictable ids (96 bits media, 64 bits source), grants per screen and per desktop session, expiry; URLs stay in the relay. Tested: no grant → 403, phone or pending screen → 401, revoked → 401, ended session → 404. |
| S19 | Upstream fetches trusted DNS: a poisoned or rebinding answer for an allowed host could point the relay to the LAN or loopback. | Low | Guarded `lookup` keeps only public unicast addresses, the connection uses the validated answer (no TOCTOU), the peer address is checked again, redirects are refused. IPv4, IPv6, IPv4-mapped/compatible, NAT64 and 6to4 forms tested. |
| S20 | The desktop API trusted a static header and a `chrome-extension://` Origin, which any local program can send (other accounts, the Windows side of WSL) — it could read the phone pairing code. | Medium | Desktop key: issued on first use, afterwards only with an approval code printed by the relay (rate limited), stored as SHA-256 hashes, compared in constant time. Keyless requests get 401 without data. |
| S21 | The phone pairing code was valid for the relay's lifetime and reusable. | Low | Single use (rotates after a pairing) and rotated every 10 minutes. |
| S22 | Screen code approvals were not rate limited (a paired phone could try all codes). | Low | 10 failures per minute per address, 40 overall. |
| S23 | Unbounded work per screen request (one upstream fetch per range, no idle timeout, the whole stream buffered in socket buffers). | Low (availability) | Block cache with a 96 MiB budget, bounded spans and read-ahead with backpressure, 4 transfers per screen and 32 overall, 20 s idle and 30 min maximum per transfer, 6 upstream slots, request budget per LAN address. |
| S24 | Remembered screens need state across restarts. | Design | Only token hashes, in a JSON file of mode 0600 in the user's configuration folder (`--no-persist` disables it, `--forget-devices` clears it); revocation removes them. Tested. |
| S25 | Diagnostics could leak secrets. | Design | The Connection Doctor JSON contains no pairing code, key, cookie or media URL (tested); exports stay local. |
| S26 | Plain HTTP on the LAN. | Documented | Optional HTTPS on port 4782 with a certificate the person's devices trust (`--tls-cert`, `--tls-key`); cookies are then `Secure` and LAN clients must use HTTPS. TLS validation is never disabled (the LAN self-check validates the certificate like a phone would). |
| S27 | New dependencies. | Info | `qrcode-generator` 2.0.4 (MIT, no dependency) for QR codes in the popup and the screen lobby; `jsqr` 1.4.0 (Apache-2.0) for tests only. QR codes hold a local address and at most the 3-minute screen code. |

Unchanged by design (documented risks):

- Relay traffic on the LAN is plain HTTP unless HTTPS is configured; session cookies cannot be `Secure` then.
  Anyone on the same network who can observe traffic can see commands and the screen stream. Use trusted networks
  (the README says so). A self-signed certificate is not a universal answer: each device must trust it.
- A program running as the same OS user can read the extension's storage and the relay's state file; a local relay
  cannot defend against that. The desktop key protects against other accounts and other machines.
- Screens are trusted to report honestly about themselves; a malicious screen can only degrade its own playback
  plan or claim the sound, which a phone or the popup can take back or revoke.
- Scripts on x.com can post messages that look like the observer's. They can at most suggest operation ids for
  allowlisted X operations or fake clips that still pass the media host allowlist, which is no more than the page
  itself can already do with the user's session.
- `--lan` binds `0.0.0.0` and filters peers; on Windows/WSL the firewall rule is scoped to the local subnet and the
  active adapter.

## Dependencies

`pnpm audit --prod --audit-level high`: no known vulnerabilities at the last review (see the CI job of the same
name, which runs on every push). Runtime code bundled into artifacts:
react, react-dom, scheduler, zod, zustand, @floating-ui/{dom,core,utils}, lucide-static, qrcode-generator. pnpm's minimum release age
policy is kept on, and only esbuild may run install scripts (`allowBuilds`).
