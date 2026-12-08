<div align="center">

<img src="assets/brand/banners/readme-ice.png" alt="ScrollKit — Control the feed." width="100%">

ScrollKit is an open-source Chrome extension for watching videos on X. Browse a vertical feed, read auto-scrolling replies alongside the video, or keep watching in a floating mini player. Use your phone as a remote or play the same video on a TV browser on your local network.

**[Download ScrollKit for Chrome](downloads/ScrollKit.zip?raw=true)** · [Build from source](docs/DEVELOPMENT.md)

[Install](#install) · [Phone remote](#phone-remote) · [External screen](#external-screen) · [Architecture](#architecture) · [Français](README.fr.md)

</div>

## Install

ScrollKit runs on X in Chrome 121 or newer, or a compatible Manifest V3 Chromium browser. Install it as an unpacked extension.

1. [Download ScrollKit.zip](downloads/ScrollKit.zip?raw=true) and extract everything into a folder named **ScrollKit**.
2. Open `chrome://extensions`, turn on **Developer mode**, then choose **Load unpacked**. Select the **ScrollKit** folder you just extracted, where `manifest.json` is.
3. Open or reload [x.com](https://x.com) and click **ScrollKit** at the top right or on a video. You can also open ScrollKit from Chrome’s **Extensions** menu (the puzzle icon).

**Guided setup on Windows.** Open **Install ScrollKit (Windows).cmd** in the extracted folder. It opens a visual guide in Chrome with the installed folder’s path ready to copy and adds a phone remote shortcut to the Start menu.

## Use

Scroll or press ↑/↓ to switch videos, press `R` for replies, or press `P` for the floating mini player. Search X for videos on any topic (`/`), keep your X home feed beside the video (`X`), and preview a video by resting the mouse on its thumbnail. The player also offers shuffle, captions, translation, speed control from 0.25× to 2×, and A–B loops. Press `?` to see the shortcuts. [Player and setup guide](docs/USAGE.md)

<p align="center">
  <img src="assets/screenshots/desktop/player-replies.png" alt="ScrollKit’s desktop player with a vertical video and auto-scrolling replies beside it" width="100%">
</p>

## Phone remote

Open **Mobile remote** in the Chrome extension popup and allow the local connection. On Windows, the popup starts the relay for you after the guided setup; elsewhere, launch **Start ScrollKit Remote** for your operating system from the extracted folder. Then pair your phone on the same Wi-Fi with the QR code and the six-digit code.

The remote has a d-pad with speed and volume under your thumbs, a search field to start a feed about any topic, the session history, the replies of the current post and the display settings of the desktop player. [Remote setup and troubleshooting](docs/USAGE.md#phone-remote)

## External screen

With the relay running, open the **External screen** address from the popup in your TV, console or computer’s browser. Approve the screen’s code from the popup or phone to play the current video there, with its post and on-screen comments. With the sound on the computer, the TV stays in sync with it; with the sound on the TV, it plays smoothly at its own pace. ScrollKit picks the best quality the screen can play without stalling. [Pairing guide](docs/USAGE.md#external-screen) · [Browser and device compatibility](docs/RECEIVERS.md)

<p align="center">
  <img src="assets/screenshots/mobile/remote-player.png" alt="Playback controls in the phone remote" width="25%">
  <img src="assets/screenshots/screen/playing.png" alt="A video playing on an external screen" width="65%">
</p>

## Privacy

ScrollKit runs locally without an account, a hosted backend, analytics or telemetry. It uses your existing X session in Chrome. The optional relay runs on your computer to connect your devices. [Privacy policy](PRIVACY.md) · [Security](SECURITY.md)

## Architecture

| Application | What it does |
| --- | --- |
| [`apps/extension/`](apps/extension/) | Chrome extension with the X player, mini player and popup. |
| [`apps/remote/`](apps/remote/) | Web app that turns your phone into a remote control. |
| [`apps/screen/`](apps/screen/) | Browser-based player for TVs and other external screens. |
| [`apps/relay/`](apps/relay/) | Local Node.js relay that serves the web apps and connects them to Chrome. |

Shared code and the X adapter live in [`packages/`](packages/). The checkout’s [`remote/server.mjs`](remote/server.mjs) keeps the documented relay launch command working. [`packaging/`](packaging/) contains the installer and launchers, [`tools/`](tools/) the build and packaging tools, [`tests/`](tests/) the test suites, and [`assets/`](assets/) the brand files and screenshots.

## Development

See the [development guide](docs/DEVELOPMENT.md) for builds, tests and packaging, the [architecture guide](docs/ARCHITECTURE.md) for how the workspace fits together, and [CONTRIBUTING.md](CONTRIBUTING.md) for contributing.

## License

ScrollKit is distributed under the [GNU Affero General Public License v3.0 only](LICENSE). Distribution ZIPs include the corresponding source and third-party notices. Icons by [Lucide](https://lucide.dev). ScrollKit is independent of X Corp.
