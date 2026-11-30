# Contributing to ScrollKit

Thanks for helping. ScrollKit is local-first: no backend, analytics or telemetry, and it should stay that way.

## Getting started

```sh
pnpm install
pnpm check        # lint, types, unit tests, build, artifact checks
pnpm test:e2e     # browser tests (first: pnpm exec playwright install --with-deps chromium)
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for every command and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
for where code belongs.

## Pull requests

- Keep changes focused; describe the user-visible effect.
- Add regression coverage alongside the change. Use `tests/e2e` for flows that need the Chrome extension.
- Review the [development conventions](docs/DEVELOPMENT.md#conventions) before changing UI or shared code.
- Use the [adapter guide](docs/ADAPTERS.md) for new platforms.

## Reporting security issues

See [SECURITY.md](SECURITY.md).
