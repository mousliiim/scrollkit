// Compatibility entry for repository checkouts: `node remote/server.mjs [--lan] [--configure-lan] [--lang en|fr]`.
// The relay is built into apps/relay/dist (the portable ZIP ships that folder as `remote/`).
import { existsSync } from 'node:fs';

const bundle = new URL('../apps/relay/dist/server.mjs', import.meta.url);
if (!existsSync(bundle)) {
  console.error('ScrollKit Remote · Build the relay first: pnpm install && pnpm build');
  process.exit(1);
}
await import(bundle.href);
