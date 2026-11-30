# Developing ScrollKit

## Requirements

- Node.js 22.12 or newer (24 LTS recommended). The portable relay alone runs on Node.js 22.
- pnpm 12, pinned through `packageManager`. The workspace allows only esbuild to run dependency install scripts.
- Chromium-based browser for the extension. `zip` and `unzip` for `pnpm package`.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm install` | Installs the workspace from `pnpm-lock.yaml` (CI uses `--frozen-lockfile`). |
| `pnpm dev` | Extension in watch mode and the relay (rebuilt on change). |
| `pnpm dev:extension` | WXT dev build in `apps/extension/dist/chrome-mv3-dev`; load it once, it reloads itself. |
| `pnpm dev:remote` / `pnpm dev:screen` | Vite dev servers for the phone remote / external screen, proxying `/api` to a relay on port 4781. |
| `pnpm dev:relay` | Rebuilds the relay bundle on change. Start it with `pnpm relay` (add `-- --lan` for phones). |
| `pnpm build` | Remote and screen pages, relay bundle, extension (`apps/extension/dist/chrome-mv3`). |
| `pnpm typecheck` | `tsc` for every workspace and for the tests. |
| `pnpm lint` / `pnpm format` | Biome check / format. |
| `pnpm test` | Vitest: unit tests of every package and app, integration tests. |
| `pnpm test:e2e` | Builds the e2e extension and runs Playwright against local x.com fixtures and an in-process relay. Run `pnpm build` first to prepare the relay assets. |
| `pnpm check` | Lint, types, unit tests, build and artifact verification. |
| `pnpm package` | Builds, writes `dist/scrollkit-<version>.zip` and `downloads/ScrollKit.zip`, verifies them. |
| `pnpm screenshots` | Renders the product screenshots into `assets/screenshots` (see [DESIGN.md](DESIGN.md)). |
| `pnpm demo-media` | Generates the demonstration clips used by the screenshots (`test-results/demo-media`). |
| `pnpm bench` | Player, phone and page benchmarks; see [BENCHMARKS.md](BENCHMARKS.md). |
| `pnpm exec playwright test -c tests/bench/playwright.config.ts screen` | External screen benchmark (switches, first frame, drift, upstream traffic; normal and degraded network). |
| `node tests/bench/relay-load.mjs` | Relay load and endurance (child process: CPU, memory, time to first byte, cache; 1, 4 and 8 screens). |

Load the built extension from `apps/extension/dist/chrome-mv3` in `chrome://extensions` (Developer mode → Load
unpacked). Use `node remote/server.mjs --lan` from a built checkout or from an extracted portable ZIP.

## Releases

The extracted `ScrollKit.zip` folder loads directly in Chrome. The built extension lives at the archive root,
beside the Windows installer and launchers. Guided Windows installs still load from `%LOCALAPPDATA%\ScrollKit\extension`.

`pnpm package` includes the AGPLv3 text, copyright and dependency notices in both ZIPs. It embeds the same
`source.zip` at the root of the extension ZIP and at `remote/public/source.zip` in the portable ZIP. The packaged
relay also serves it at `/source.zip`. Extract this archive, run `pnpm install --frozen-lockfile`, then run
`pnpm build` to rebuild the distributed code.

Run `pnpm check`, `pnpm test:e2e` and `pnpm package` before a release. Commit the updated `downloads/ScrollKit.zip`
with the version bump so the README download links keep working directly from the repository. The versioned
extension-only ZIP in `dist/` is generated locally and uploaded by CI as a build artifact. The manually triggered
**Prepare release** workflow builds both ZIPs and creates a draft for review.

## Tests

- **Unit and integration** (`pnpm test`): packages and apps have a `test/` folder; cross-package tests live in
  `tests/integration`. Vitest discovers its config at the root. The test typecheck uses `tests/tsconfig.typecheck.json`.
- **Browser** (`pnpm test:e2e`): `tests/e2e` launches Chromium with the extension in a fresh profile. `support/x-site.ts`
  serves a synthetic x.com (pages, the JavaScript bundle the client reads operation ids from, GraphQL timelines,
  replies, search and mutations) and media from `tests/fixtures/media`. Nothing reaches the real X. The relay runs
  in-process on port 4781 with a media stub. The e2e build grants the relay host permission because a test cannot
  accept Chrome's permission prompt. Watch history can skip fixture videos in a second Home session, so open a
  specific video from its native video button when a test needs playback.
- **Screenshots** (`tests/screenshots`): real builds, demonstration data (fictional accounts, generated clips and
  avatars), written to `assets/screenshots`. Inspect them after any visual change.
- **Platform adapters**: `adapterContractProblems()` from `@scrollkit/platform-sdk` checks any adapter; see
  [ADAPTERS.md](ADAPTERS.md).

Playwright uses its root config for end-to-end tests. The benchmark and screenshot commands select the
`playwright.config.ts` in `tests/bench/` and `tests/screenshots/` respectively.

`tests/e2e/screen-engines.spec.ts` also runs the screen in Firefox when Playwright's Firefox is installed
(`pnpm exec playwright install firefox`); it is skipped otherwise.

The relay and the browser tests use the fixed port 4781. If a relay is already running on your machine, stop it
first, or run the tests in a private network namespace on Linux:
`unshare -rn sh -c 'ip link set lo up && pnpm test:e2e'`.

On a machine without Chromium's system libraries, `pnpm exec playwright install --with-deps chromium` installs them
(needs root). Without root, the libraries can be extracted locally and passed with `LD_LIBRARY_PATH`.

## Conventions

- TypeScript strict with `noUncheckedIndexedAccess`; untrusted data is `unknown` and narrowed (`record()`, `at()`)
  or parsed with the protocol schemas. No `any`, no non-null assertions in sources.
- Media work stays on native APIs (`HTMLVideoElement`, `requestVideoFrameCallback`, `AbortController`); React is
  for pages that are not driven at media rate (popup, phone remote).
- Document Picture-in-Picture uses a separate window realm. Check its DOM nodes structurally.
- WXT auto-imports are disabled. Import `defineContentScript`, `browser` and other WXT helpers explicitly.
- New user-facing text goes into `packages/i18n/src/catalog.ts` with its French translation (the phone remote and
  the screen use French source phrases, the extension English ones; both directions are translated).
- Colors, spacing and type come from `packages/ui/src/tokens.css` (`--sk-*`); never hard-code a new palette.
- Shared packages are consumed as TypeScript source and marked `sideEffects: false`; keep module top levels free of
  work so bundles stay small (the MAIN-world observer must not pull Zod).
