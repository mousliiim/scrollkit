# Working on ScrollKit

ScrollKit is a local-first Chrome extension for X video, with a phone remote and external screens.

Start with the [development guide](docs/DEVELOPMENT.md) and [architecture](docs/ARCHITECTURE.md).
Check the [compatibility rules and feature matrix](docs/COMPATIBILITY.md) before changing existing behavior.
Use the [protocol](docs/PROTOCOL.md), [media engine](docs/MEDIA-ENGINE.md), [adapters](docs/ADAPTERS.md),
[design](docs/DESIGN.md) and [receivers](docs/RECEIVERS.md) guides for the area you touch.

## Validation

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test:e2e
pnpm screenshots
pnpm package
```

Run browser tests after building the relay and web apps. Inspect the screenshots after UI changes.
Rebuild and check both ZIPs after packaging changes. [Setup and command details](docs/DEVELOPMENT.md)

## Project constraints

- Preserve the [storage keys, ports, routes and relay launch command](docs/COMPATIBILITY.md#stable-data-and-interfaces).
  Keep the relay Host, Origin, loopback and desktop-key checks.
- Use [protocol schemas](docs/PROTOCOL.md) at context boundaries and update the tests in `packages/protocol/test`.
  Cover new relay routes in `apps/relay/test/security.test.ts`. Keep receiver paths opaque and route upstream media
  through the guarded fetcher and the platform delivery policy. A client must never choose the upstream URL.
- Keep platform-specific code in `packages/adapters/<id>`, gate controls on adapter capabilities and keep media
  allowlists exact. Shared packages must stay adapter-free. [Adapter contract](docs/ADAPTERS.md)
- Keep the MAIN-world observer tiny, free of Zod and extension APIs, and at `document_start`. Keep the in-page
  player vanilla TypeScript. [Extension architecture](docs/ARCHITECTURE.md#extension-appsextension)
- Keep the [receiver runtime](docs/MEDIA-ENGINE.md#receiver-runtime-and-fallbacks) ES5 and its shared contracts Zod-free.
- Follow the [TypeScript and localization conventions](docs/DEVELOPMENT.md#conventions). Use the existing
  [design tokens and brand assets](docs/DESIGN.md).
