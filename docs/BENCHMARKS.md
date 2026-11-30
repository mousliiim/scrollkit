# Benchmarks

Lab measurements on one machine (Linux x86-64, 12 vCPU), Chromium 159.0.8154.6 (Playwright 1.65.1), Node 24.22.1, against
the synthetic x.com of the browser tests and an in-process relay. Absolute values are lab numbers; comparisons
between versions measured the same way are what matter. Nothing here is estimated.

## Adaptive Media Engine compared with ScrollKit 1.0 (2026-11-28)

"Before" is ScrollKit 1.0 (commit `9e68b7c`, built in a separate worktree); "after" is the Adaptive Media Engine.
Same machine (Linux x86-64, 12 vCPU), Chromium 159.0.8154.6, Node 24.22.1, same fixtures. Runs alternated before/after; each
cell is the median of three runs with the range of the three medians in parentheses. Nothing here comes from a real
TV, console or phone.

### External screen (`tests/bench/screen.spec.ts`)

A desktop player, a phone and one screen in one browser, a relay in-process with a simulated CDN. "Normal": CDN 30 ms
to first byte, 50 Mbit/s per response, unthrottled relay → screen link. "Degraded": CDN 150 ms and 6 Mbit/s, screen
link throttled by Chromium to 60 ms and 8 Mbit/s. Four switches forward on unseen videos ("cold"), four back
("warm"), each measured from the phone tap to the first presented frame of the new video on the screen
(`requestVideoFrameCallback`); then 10 s of steady playback (drift sampled 40 times with wall-clock timestamps on
both pages), then 10 phone commands. The relay is restarted for each network profile, so "cold" really starts
without relay cache.

| Normal network | Before | After |
| --- | ---: | ---: |
| Pairing approved → first frame on the screen | 755 ms (754–755) | 531 ms (521–541) |
| Video switch, cold, p50 / p95 | 261 / 347 ms | 192 / 217 ms |
| Video switch, warm, p50 / p95 | 314 / 433 ms | 224 / 259 ms |
| Drift after stabilization, p50 / p95 / max | 10.8 / 10.9 / 87.5 ms | 8.0 / 8.1 / 61.9 ms |
| Phone → desktop command, p50 / p95 | 80 / 147 ms | 81 / 106 ms |
| Buffering during 10 s of steady playback | 16.8 ms | 15.4 ms |
| Upstream (CDN) requests / volume for the run | 38 / 7.3 MB | 5 / 2.0 MB |
| Media requests / volume received by the screen | 40 / 4.4 MB | 19 / 7.0 MB |
| Screen main-thread time per second, JS heap | 0.008 s, 4.0 MB | 0.009 s, 3.8 MB |
| Failed switches | 0 | 0 |

| Degraded network | Before | After |
| --- | ---: | ---: |
| Pairing approved → first frame | 1519 ms (1513–1526) | 857 ms (854–877) |
| Video switch, cold, p50 / p95 | 1006 / 1696 ms | 513 / 1241 ms |
| Video switch, warm, p50 / p95 | 649 / 1583 ms | 540 / 1114 ms |
| Drift after stabilization, p50 / p95 / max | 5.4 / 9.2 / 9.2 ms | 7.5 / 9.9 / 9.9 ms |
| Phone → desktop command, p50 / p95 | 61 / 75 ms | 68 / 95 ms |
| Buffering during 10 s of steady playback | 10.0 ms | 3.5 ms |
| Upstream requests / volume | 44 / 5.9 MB | 7 / 2.6 MB |
| Media requests / volume received by the screen | 45 / 1.9 MB | 57 / 2.1 MB |
| Failed switches | 0 | 0 |

Reading the results:

- Switching videos on the screen is about 25–30 % faster on a good network and about twice as fast at the median on a
  slow one: the next video's first bytes are already in the relay (prefetch), and repeated ranges come from memory.
- The relay downloads 4–6 times less from the CDN: one fetch per 2 MiB span instead of one per range request.
- On the normal network the screen receives more bytes (7.0 vs 4.4 MB): the relay answers from memory faster than
  the simulated CDN, so the video element buffers further ahead. On the degraded link the volumes are equal.
- Drift is within a few milliseconds in both builds once stable; the new build removes the occasional large outlier on
  the normal network. In the degraded profile the medians differ by 2 ms, within run-to-run variation (0.5–9.7 ms).
- Commands in the degraded profile are 7 ms slower at the median (p95 +20 ms): the phone's requests share the
  throttled browser with a screen that now downloads ahead. They stay far below the remote's polling interval.
- The first measurement of this benchmark (before clock offset estimation) showed a regression of pairing → first
  frame (2.1 s, the pending screen polled every 2 s) and of degraded drift (p95 164 ms, a half-RTT correction that
  SSE does not need). Both were fixed (400 ms polling while a code is shown, NTP-style relay clock offset) before
  these runs.

### Relay load and endurance (`tests/bench/relay-load.mjs`)

The relay bundled from each checkout runs in a child process; a simulated CDN in the same process serves 8 clips of
4 MiB (30 ms to first byte, 50 Mbit/s per response). Screens read each new video like a video element (first MiB at
full speed, then 3 Mbit/s for 1.5 s), seek to the middle, and the desktop moves to the next clip every 2.2 s (24
switches, the 8 clips three times). CPU and resident memory of the relay process come from `/proc`. Two runs each;
the table shows the first, the second differs by less than 0.1 % CPU and 5 MB. The memory includes the simulated
CDN's 32 MiB of clips. 1.0 supported one screen only.

| | Before, 1 screen | After, 1 screen | After, 4 screens | After, 8 screens |
| --- | ---: | ---: | ---: | ---: |
| Relay CPU | 1.2 % | 0.9 % | 1.5 % | 2.2 % |
| Relay memory start → peak | 64 → 110 MB | 73 → 137 MB | 73 → 141 MB | 75 → 146 MB |
| Time to first byte, p50 / p95 / max | 41 / 43 / 46 ms | 0.5 / 1.1 / 54 ms | 0.4 / 2.2 / 53 ms | 0.4 / 4.5 / 55 ms |
| Seek, time to first byte p50 / p95 | 41.3 / 41.8 ms | 0.9 / 1.8 ms | 0.7 / 2.3 ms | 0.7 / 3.1 ms |
| Delivered to screens | 66 MB | 66 MB | 264 MB | 528 MB |
| Upstream requests / volume | 48 / 144 MB | 16 / 32 MB | 16 / 32 MB | 16 / 32 MB |
| Errors | 0 | 0 | 0 | 0 |

The old relay fetched 144 MB from the CDN to deliver 66 MB (each range went upstream and the rest of the response
filled socket buffers before the screen aborted). The new relay fetches each clip once (32 MB) and serves every
screen from memory; adding screens costs CPU, not upstream traffic. The worst time to first byte (≈ 54 ms) is a cold
128 KiB block from the simulated CDN.

Endurance: 300 media switches with one screen, resident memory sampled every 25 switches — before 68 → 104 MB, stable;
after 74 → 122–127 MB, stable (the cache fills to its working set, then stays bounded). No errors in either build.

### Player and pages (`tests/bench/bench.spec.ts`, `pages.spec.ts`)

The in-page player code only gained descriptor building while a screen is connected. Three runs each (medians,
range):

| Scenario | Before | After |
| --- | ---: | ---: |
| Launcher in the page after navigation start | 35.9 ms (28.6–46.8) | 31.0 ms (29.9–33.0) |
| Click on a video → player playing | 31.2 ms (22.6–34.5) | 31.0 ms (23.6–32.6) |
| Next video → playing | 12.6 ms (8.6–12.7) | 8.4 ms (5.5–13.5) |
| JS heap after 10 open/close cycles; growth | 3.3 MB; 177 kB | 3.3 MB; 183 kB |
| Phone command → desktop video changed | 44 ms | 46 ms |
| Screen drift vs desktop (historical method), median | 34.0 ms (32.7–88.9) | 25.2 ms (24.6–25.4) |
| Phone remote ready / screen code shown (4× CPU throttling, one run) | 321 / 199 ms | 326 / 190 ms |

These scenarios are noisy on this machine (the same build varies by ±10 ms between runs); the differences are within
that noise except the screen drift.

### Bundle sizes (bytes)

| Artifact | Before raw | Before gzip | After raw | After gzip | Change (gzip) |
| --- | ---: | ---: | ---: | ---: | ---: |
| MAIN-world observer | 6,905 | 3,013 | 6,935 | 3,024 | +11 |
| ISOLATED content script | 241,783 | 71,278 | 248,573 | 73,600 | +2,322 |
| Service worker | 43,435 | 13,857 | 48,321 | 15,482 | +1,625 |
| Popup JS | 287,127 | 84,836 | 315,841 | 94,366 | +9,530 |
| Popup CSS | 10,198 | 2,826 | 10,904 | 2,982 | +156 |
| Phone remote JS | 312,209 | 95,122 | 329,178 | 100,178 | +5,056 |
| Phone remote CSS | 27,693 | 6,573 | 29,631 | 6,889 | +316 |
| Screen module | 35,886 | 12,645 | 24,152 | 8,713 | -3,932 |
| Screen CSS | 9,456 | 2,976 | 10,812 | 3,307 | +331 |
| Screen ES5 runtime | 7,048 | 2,900 | 23,718 | 9,320 | +6,420 |
| Relay | 125,137 | 32,145 | 225,590 | 58,561 | +26,416 |
| Extension ZIP | 192,648 | — | 206,556 | — | +13,908 (raw) |
| Portable ZIP | 407,308 | — | 456,636 | — | +49,328 (raw) |

The screen now ships one universal runtime (9.3 kB gzip, every browser) and a small module (8.7 kB, modern browsers:
MediaCapabilities and the QR code): 18.0 kB in total for a modern browser instead of 15.5 kB, and legacy browsers now
run the same player, synchronization and diagnostics instead of a simpler fallback with its own synchronization. The relay grew by
26 kB gzip (media engine, devices, diagnostics) and still has no runtime dependency. The popup grew by 9.5 kB gzip
(QR encoder, approval and screen pairing); it only loads when opened. The content script grew by 2.3 kB (media
descriptors).

## ScrollKit 1.0 compared with the previous build (2026-11-28)

"Before" is the engineering-modernized build that preceded the ScrollKit redesign; "after" is ScrollKit 1.0. Both ran
the same scenarios (`tests/bench/bench.spec.ts`), alternating, three runs each; the table shows the median of the
three runs (each run is itself a median of 7 rounds).

| Scenario | Before | After |
| --- | ---: | ---: |
| Launcher in the page after navigation start | 27.0 ms (25.5–27.3) | 29.2 ms (29.2–31.1) |
| Click on a video → player playing | 26.5 ms (25.7–29.6) | 23.3 ms (20.3–24.8) |
| Next video → playing | 9.4 ms (6.6–12.3) | 6.1 ms (5.2–10.0) |
| JS heap used after 10 open/close cycles (GC) | 3.2 MB | 3.2 MB |
| Heap growth over those 10 cycles | 183 kB (177–202) | 180 kB (175–187) |
| DOM nodes after the cycles | 2,232 | 2,416 |
| X requests per player opening | 1 | 1 |
| Phone command → desktop video changed | 27 ms (27–30) | 31 ms (30–32) |
| External screen drift vs desktop, median | 89.7 ms (28.5–90.2) ¹ | 29.2 ms (28.4–29.9) |
| External screen drift, worst sample | 99.5 ms (42.5–100.7) ¹ | 38.6 ms (36.6–40.1) |

¹ Two of the three "before" runs had one late screen resynchronization; the third (28.5 ms) matches the "after" runs.
The screen engine did not change.

Page readiness on an emulated mid-range phone (CPU throttled 4×, one run each): phone remote pairing field enabled
313 → 329 ms, external screen code displayed 150 → 177 ms, extension popup launch button enabled 101 → 118 ms.

### Bundle and archive sizes (bytes)

| Artifact | Before raw | Before gzip | After raw | After gzip | Change (gzip) |
| --- | ---: | ---: | ---: | ---: | ---: |
| MAIN-world observer | 6,906 | 3,012 | 6,905 | 3,013 | +1 |
| ISOLATED content script | 226,743 | 82,617 | 234,138 | 69,976 | −12,641 |
| Service worker | 41,502 | 13,290 | 42,212 | 13,523 | +233 |
| Popup JS | 240,727 | 75,009 | 280,892 | 83,110 | +8,101 |
| Popup CSS | 4,598 | 1,547 | 8,965 | 2,618 | +1,071 |
| Phone remote JS | 299,956 | 91,351 | 305,817 | 93,133 | +1,782 |
| Phone remote CSS | 17,190 | 4,675 | 22,192 | 5,443 | +768 |
| Screen module | 29,175 | 10,724 | 32,309 | 11,602 | +878 |
| Screen CSS | 8,646 | 2,476 | 10,626 | 3,038 | +562 |
| Screen ES5 bootstrap | 6,781 | 2,789 | 6,791 | 2,793 | +4 |
| Relay | 112,772 | 28,926 | 118,070 | 30,363 | +1,437 |
| Extension ZIP | 215,492 | — | 189,048 | — | −26,444 |
| Portable ZIP | 378,886 | — | 380,630 | — | +1,744 |

### Reading the results

- The media engine did not change: opening, switching videos and heap growth are equal within noise; the player
  opens slightly faster.
- The launcher appears about 2 ms later: it now decodes the official SVG logo instead of two small PNGs. The content
  script is 12.6 kB smaller compressed for the same reason (PNG data URLs compress poorly).
- The player has 184 more DOM nodes (logo variants, auto-scroll speed menu, the switch, the replies counter).
- The popup grew by 8 kB gzip (platform registry, Lucide icons, relay panel); it is only loaded when the popup opens.
- The phone remote is about 4 ms slower per command; the status now carries a short post summary and the platform
  capabilities. It stays far below the 1.2 s polling interval of phones.

## Engineering modernization (2026-11-27)

The previous comparison (the original single-file build against the modernized monorepo) found equal media
performance, a +10 kB gzip cost for validation in the content script and +68/+69 kB gzip for React in the popup and
the phone remote. Its detailed tables are kept in the project history.

## Reproducing

```sh
pnpm build && pnpm --filter @scrollkit/extension build:e2e
pnpm exec playwright test -c tests/bench/playwright.config.ts bench.spec pages popup   # bench-new.json, pages-new.json
pnpm exec playwright test -c tests/bench/playwright.config.ts screen                  # screen-new.json
node tests/bench/relay-load.mjs                                                  # relay-load-new.json

# The same against another checkout (built, including build:e2e):
SCROLLKIT_BENCH=old SCROLLKIT_BASELINE=/path/to/checkout pnpm exec playwright test -c tests/bench/playwright.config.ts screen
node tests/bench/relay-load.mjs --root /path/to/checkout --protocol old --screens 1
```

To compare with another build, check it out in a separate worktree, build it the same way and run the same command
there; alternate the runs. The relay uses port 4781: stop any running relay first.
