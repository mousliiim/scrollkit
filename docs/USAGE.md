# Using ScrollKit

[Install ScrollKit](../README.md#install) · [Français](USAGE.fr.md)

## Use

- **Open the player**: the ScrollKit button on a video starts on that video; the launcher or the popup starts from
  the page you are on.
- **Navigate**: scroll or use ↑/↓ for the previous or next video. Press `?` for every shortcut. The arrow at the top
  left (or `Esc`) goes back to X.
- **Search**: the field at the top (`/`) finds videos about a topic on X and plays them as a new feed. Your recent
  searches show under the field (`Shift`+`Delete` or the ✕ of a row forgets one). In narrow windows, the magnifier
  opens the field.
- **Random feed**: the dice button in the header replaces the feed with a random mix of videos, like shuffle on the
  phone remote.
- **Side column**: four tabs beside the video. **Up next** lists the next videos of the feed (select one to play
  it) with their length when X gives it, and holds the **Autoplay** switch. **Replies** (`R`): `A` turns on
  auto-scroll and the `1×` button next to it sets the pace; scrolling the list yourself pauses auto-scroll for a few
  seconds. **History** (`H`) lists the videos watched in this session; a video of an earlier feed (after the dice,
  for example) plays again with related videos. Rest the mouse on a thumbnail to preview a few seconds of the video.
  **X feed** (`X`) shows the posts of your X home timeline, text and photos included, while the video keeps playing:
  a video of the feed plays in the player, likes and bookmarks are real, **Translate** shows under posts in another
  language, and the bubble opens the post with its replies (the arrow or `Esc` goes back to the feed).
- **Video menus**: the `…` button of a video in Up next or History (or a right click, or the Menu key) likes or
  bookmarks it on X, copies its link, opens it or its author on X, and removes it from the history. ↑/↓ move between
  videos and between menu items; `Esc` closes the menu.
- **Cinema mode**: press `C` or the wide rectangle in the controls. The video takes the full width; ScrollKit
  remembers the choice. The colors of the video fill the bars beside it. The settings menu
  then repeats the **Autoplay** switch of the hidden column.
- **Description**: **Show more** (or a click on the text under the video) opens the whole post in a **Description**
  panel over the side column; the video stays in place. `Esc`, ✕ or **Show less** closes it.
- **Ambient light**: in the settings, **Ambient light** fills the empty bars beside a vertical or square video with
  its colors outside cinema mode too.
- **Authors**: select the author's photo under the video, or a photo in the replies, to see their profile (bio,
  followers, join date). Next to the dates, a globe shows where X places the account (country or region); a small
  shield marks a place X says may not be accurate. Check marks keep X's colors: blue, gold for organizations, grey
  for governments.
- **Replies**: like, repost or bookmark a reply right in the panel; the bubble opens X to answer it.
- **Translate**: under a post or a reply in another language, **Translate** uses Chrome's built-in translator, on
  your computer. The first time for a language, Chrome downloads it (the progress shows on the button).
- **Subtitles**: the CC button opens a menu: off, the original language, or **Translated into** a language you pick
  (your browser's language by default). That language is also used by the **Translate** buttons.
- **Smart Zoom**: double right-click the video to zoom (2.5×) on the point under the pointer; the video keeps
  playing. While zoomed, the wheel zooms in and out around the pointer (up to 8×), a drag moves the picture, and
  another double right-click, `Esc` or the ⟲ button of the level shown at the top right zooms back out. `+` and `-`
  zoom from the keyboard; the zoom resets on the next video. A single right-click opens a short menu (zoom here,
  capture, draw); right-click again for the browser's own menu.
- **Capture**: `S`, or the tools button in the controls, freezes the frame on screen. Drag over it to keep an area
  (the handles resize it, the arrow keys move it), or pick **Whole image** or, when zoomed, **Zoomed area**.
  **Copy** (`Enter`) puts a PNG in the clipboard and **Download** saves it, at the video's full resolution, with or
  without your drawings. If a video doesn't let ScrollKit read its image, nothing is copied and the workshop says so.
- **Draw**: `D` opens the drawing bar over the video: pen, highlighter, arrow, rectangle, ellipse and eraser
  (`1`–`6`), a color and a thickness, undo (`Ctrl`+`Z`), redo (`Ctrl`+`Shift`+`Z`) and clear. `Shift` draws straight
  arrows, squares and circles. Drawings stick to the picture when it is zoomed or resized and stay with each video
  for the session; `Esc` or `D` stops drawing.
- **Mini player**: press `P` or the mini player button in the controls. Its size can be changed from the settings (`Z`).
- **Settings**: the gear opens quality, download, mini player size, theme, language and shortcuts.

## Phone remote

The phone remote and the external screen go through a small relay that runs on your computer. No technical
knowledge is needed:

1. **Start the remote.** On Windows, open **ScrollKit Remote** from the Start menu (or double-click
   **Start ScrollKit Remote (Windows)** in the extracted folder). On macOS and Linux, double-click
   **Start ScrollKit Remote (Mac, Linux)** (macOS, the first time: right-click it and choose Open). The first time, it offers to download Node.js, the free program the relay
   runs on (about 30 MB, from nodejs.org, checked, no administrator rights), unless Node.js 22+ is already installed.
   Keep its window open. On Windows, accept the prompt that allows network access. After this first time, the popup's
   **Start the remote** button starts it for you (Windows).
2. **Connect Chrome.** On X, open the ScrollKit popup and choose **Mobile remote**, then allow the local connection
   Chrome asks for. If the relay is not running yet, the popup shows these steps and connects by itself as soon as it
   starts.
3. **Pair the phone.** On a phone on the same network, scan the QR code in the popup or open the address shown there
   (for example `http://192.168.1.20:4781`), and enter the 6-digit code. Each code works once and changes every
   10 minutes.

The first browser that connects to the remote is remembered by it. Another browser (or Chrome after reinstalling
ScrollKit) is asked for an approval code that the remote window prints: type it in the popup.

<details>
<summary>Start the relay from a terminal</summary>

With [Node.js](https://nodejs.org/) 22 or newer installed, run this in the extracted folder:

```sh
node remote/server.mjs --lan
```

`--lan` lets devices on your local network connect; without it the relay only accepts this computer. On Windows,
ScrollKit adds a firewall rule limited to your local subnet (administrator prompt).

</details>

The remote has four views: **Remote** (a search field for videos about a topic and shuffle at the top, the post,
the pad with speed on the left and volume on the right, then display toggles and settings), **History** (videos
watched in this session; tap one to play it again), **Replies** (read replies on the phone and drive the desktop
panel) and **Screens**.

<details>
<summary>WSL, firewalls and troubleshooting</summary>

- **WSL 2 (NAT mode)**: the same `--lan` command configures Windows port forwarding and the firewall, then checks
  the connection. In mirrored mode, WSL is directly on your network and may need a Hyper-V firewall rule for TCP port
  `4781`. Running the relay from Windows PowerShell also works.
  [WSL networking](https://learn.microsoft.com/windows/wsl/networking)
- **Port**: the relay always uses TCP port `4781`. If it is taken, the relay says so; close the other relay first.
- **The phone can't connect**: use the latest address printed by the relay and make sure both devices are on the
  same network. Guest Wi-Fi and managed networks often block device-to-device traffic.
- **Security**: the relay speaks plain HTTP on your local network. Use it on networks you trust. If your devices
  trust a certificate for this computer, `node remote/server.mjs --lan --tls-cert cert.pem --tls-key key.pem` serves
  phones and screens over HTTPS on port `4782` (plain HTTP then stays on this computer).
- **Diagnostics**: in the phone remote, **Screens → Connection Doctor** shows what the relay and each screen
  measured, and exports a file without codes, keys or video addresses for a bug report. On a screen, press `i` or
  **Diagnostics**.

</details>

## External screen

1. With the phone remote running, open `http://<your computer's address>:4781/screen` in the browser of the other
   device (TV, console or computer). The popup shows this address under **External screen**.
2. The screen shows a 6-digit code and a QR code. Enter the code in the phone remote under **Screens** (or scan the
   QR code with the phone), or type it in the popup. Tick **Remember this screen** to keep it paired for 30 days,
   even after restarting the remote.
3. The screen plays the current video in sync with your computer, in the best version it can play. **Turn on
   sound** on the screen moves the audio there once the screen really plays it; it comes back to the computer when
   the screen leaves.

Several screens can play at once. The phone lists them under **Screens**: rename, move the sound, choose the quality
(Automatic, Original, Data saver, Best quality, Best compatibility), remember or remove each one.

The screen page is a plain web page (no install). It needs a browser that plays MP4 (H.264) video. Tested in
Chromium; other browsers, smart TVs and consoles are expected to work but were not tested on real devices — see
[RECEIVERS.md](RECEIVERS.md) for the compatibility table and a checklist to test yours. Videos marked as
protected or restricted on X are not sent to other screens.

## Windows installer options

The installer copies ScrollKit into `%LOCALAPPDATA%\ScrollKit` and adds **ScrollKit Remote** to the Start menu.
Run this from the extracted folder to customize the Windows installation.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup\install-windows.ps1 -Language en
# -InstallRoot <folder>   install somewhere else
# -NoOpen                 do not open the guide in Chrome
# -NoShortcut             no Start menu shortcut for the phone remote
```
