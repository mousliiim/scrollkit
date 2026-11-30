# Receivers: requirements, compatibility and physical checks

A receiver is any browser that opens `http://<computer>:4781/screen` (or `https://<computer>:4782/screen` in HTTPS
mode) and shows the video. Nothing is installed on it.

## Minimum requirements

- HTML5 `<video>` able to play MP4 (H.264 + AAC) over HTTP byte ranges — what X serves.
- JavaScript ES5 and `XMLHttpRequest`. EventSource (SSE), ES modules, MediaCapabilities, `requestVideoFrameCallback`
  and the Fullscreen API are used when present, never required.
- Same local network as the computer (or the same computer). Client isolation on a Wi-Fi network (guest networks,
  some hotels and offices) prevents any connection: use another network or the computer's own browser.

Without SSE the screen polls every second; without a settable `playbackRate` it corrects drift with seeks only
(wider tolerance); without autoplay with sound it plays muted until someone presses "Turn on sound".
With Fit selected, the screen centers the original video at its aspect ratio, including on browsers without
`object-fit`. Recognized TVs in Auto start with an original H.264 MP4 when available and try other renditions on failure.

## Compatibility matrix

Statuses: **Tested on physical device**, **Tested in browser** (automated, real browser engine), **Tested in
simulation** (fake DOM or capability profile), **Expected compatibility** (documented behaviour, not tested),
**Unsupported**, **Unknown**. Nothing below has been tested on a physical TV, console or phone by the automated
checks: no such device was available. A browser engine does not prove an embedded browser behaves the same
(autoplay, codecs, fullscreen and memory differ between products).

| Receiver | Status | Notes |
| --- | --- | --- |
| Chromium 159 (Linux) | Tested in browser | Every e2e test (pairing, playback, sync, two screens, diagnostics, audio, outage, approval) and the benchmarks. H.264, AV1, VP9 decode; HEVC refused (planner excludes it). |
| Chrome / Edge (Windows, macOS) | Expected compatibility | Same engine as above; H.264 and (with hardware support) HEVC. |
| Firefox 159 (Playwright build, Linux) | Tested in browser | `tests/e2e/screen-engines.spec.ts`: pairing, modern runtime, SSE, VP8 playback in sync (drift ≈ 20 ms). This build reports MP4 H.264 **unsupported** (no system codecs), so X videos (H.264) would be refused with "This screen doesn’t support this video format". |
| Firefox (Windows, macOS, Linux with codecs) | Expected compatibility | H.264 comes from the operating system; check the screen's Diagnostics → Formats. |
| Safari (macOS) | Expected compatibility | H.264, HEVC, native HLS. |
| Safari iOS / iPadOS | Expected compatibility | Muted inline autoplay with `playsinline`; sound needs a tap ("Turn on sound"); `volume` is read-only (handled); no element fullscreen on iPhone (the button hides). |
| Chrome Android, Samsung Internet | Expected compatibility | |
| Legacy ES5 browsers (no modules, no SSE) | Tested in simulation | `apps/screen/test/boot.test.ts` runs the real ES5 build in a fake DOM without EventSource and without fetch. |
| Samsung Tizen (2018+) | Unknown | Recent models use a Chromium-based browser; autoplay with sound and memory limits vary by year. Use the checklist. |
| LG webOS | Unknown | Chromium-based on recent models. Use the checklist. |
| Android TV / Google TV | Unknown | Often no browser installed; a third-party browser is needed. |
| PlayStation 5 | Unknown | No browser in the home menu; a browser view can sometimes be reached through links (for example in the user guide). Use the checklist if you can reach a web page. |
| PlayStation 4, Xbox (Edge) | Unknown | |
| Embedded browsers without MP4/H.264 | Unsupported | The screen explains "This screen doesn’t support this video format" and the computer keeps playing. |

When you test a device, export the Connection Doctor from the phone (Screens → Connection Doctor → Export) and
update this table with "Tested on physical device", the date and the model.

## Physical checklist

Start the remote with network access (`Start ScrollKit Remote` launcher, or `node remote/server.mjs --lan`), enable
the mobile remote in the extension popup, open a video in the player on the computer, and pair the phone.

### On the computer (second browser window or another browser)

1. Open `http://127.0.0.1:4781/screen`; a 6-digit code appears (no QR code on the same computer: expected).
2. In the popup → External screen, type the code → the window plays the same video within about a second.
3. Press `i` → the Diagnostics panel shows `modern`, the source (for example `720p`), startup time, drift.
4. Scroll to the next video on the computer → the window follows (note the delay).
5. Pause, seek and change speed on the computer → the window follows without repeated jumps.
6. "Turn on sound" on the window → the computer mutes; press it again → sound returns to the computer.
7. Close the window → within ~15 s the phone lists the screen as offline and sound stays on the computer.

### iPhone (Safari) as a screen or as the remote

1. Phone remote: scan the QR code in the popup, type the pairing code, check the transport buttons.
2. As a screen: open `http://<computer IP>:4781/screen` (or scan the screen's QR code from another phone).
3. Expect muted playback first; tap "Turn on sound": sound moves to the iPhone and the computer mutes.
4. Lock and unlock the iPhone: the screen shows "Reconnecting to ScrollKit…" briefly, then resumes in sync.
5. Turn Wi-Fi off for 10 s and back on: same expectation; no stale "connected" state while offline.
6. Diagnostics: check `Runtime`, `Formats` (H.264 and HEVC supported), `Rate control`.

### PlayStation 5

1. Find a way to open a web page (see the matrix). If none: record "Unknown — no browser reachable".
2. Open `http://<computer IP>:4781/screen`; check that the code is readable from the couch.
3. Pair from the phone; check playback, the controller's directional pad on the buttons and the Info/`i` panel.
4. Record autoplay behaviour, sound, fullscreen and whether drift stays low (Diagnostics → Drift).

### Smart TVs (Samsung, LG, Android TV)

1. Open the TV browser at `http://<computer IP>:4781/screen` and bookmark it.
2. Pair; check the first frame appears, then scroll several videos from the phone (`next` / `previous`).
3. Use the TV remote: arrows move between the buttons, OK presses them, Info toggles Diagnostics.
4. Note the runtime (`legacy` means no ES modules), formats, rate control and drift; export the Connection Doctor.
5. Turn the TV off and on (or let it sleep): a remembered screen reconnects by itself; otherwise a new code shows.
6. Restart the relay: a remembered screen reconnects without a new code.

### What to report

The exported diagnostics JSON (it contains no code, key or video address), the device model and firmware, and what
you saw. Open an issue on GitHub with these; nothing is sent automatically.
