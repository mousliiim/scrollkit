# Platform adapters

ScrollKit separates what is generic (playing, navigating, scrolling replies, remote control, external screens)
from what belongs to one social platform (its URLs, network payloads, actions and media hosts). X is the first and,
for now, only production adapter. This guide explains the contract and how a contributor can add a platform.

## The pieces

| Package | Role | Depends on |
| --- | --- | --- |
| `packages/platform-sdk` (`@scrollkit/platform-sdk`) | Contracts only: `PlatformAdapter`, `PlatformDescriptor`, capabilities, normalized content (`Publication`, `MediaItem`, `Comment`, `Author`, `ContentId`), `PlatformError`, `createMediaPolicy`, `createPlatformRegistry`, `adapterContractProblems`. | nothing |
| `packages/adapters/x` (`@scrollkit/adapter-x`) | Everything about X: MAIN-world network observer, GraphQL client, feeds (Home mixers, related, search, shuffle), post actions, replies, captions, and `xAdapter` (descriptor + URL rules + media policy). | sdk, protocol, core, storage, i18n |
| `packages/core` | Media deck, rate ramp, captions, conversation, window modes, keyboard, screen clock. | protocol, storage |
| `apps/extension` | Wires an adapter into content scripts, the player view, the popup and the service worker. | everything |

A test (`packages/platform-sdk/test/platform-sdk.test.ts`) fails if the SDK, `core`, `protocol`, `storage`, `ui` or
`i18n` import an adapter package, and the SDK has no dependency at all.

## The contract

```ts
interface PlatformDescriptor {
  id: string;                     // lowercase slug: 'x', 'youtube'…
  name: string;                   // product name shown in the popup and on the phone
  origins: readonly string[];     // HTTPS origins where the adapter runs
  capabilities: readonly PlatformCapability[];
}

interface PlatformAdapter {
  descriptor: PlatformDescriptor;
  media: MediaPolicy;             // exact HTTPS hosts for videos and images
  matches(url: URL): boolean;
  publicationFromURL(url: URL): string | undefined;
  publicationURL(id: string): string;
  profileURL(handle: string): string;
}
```

### Capabilities

`playback`, `navigation`, `discovery`, `search`, `shuffle`, `comments`, `auto-scroll`, `like`, `repost`,
`bookmark`, `download`, `share`, `external-playback`, `captions`, `quality`, `account-about`.

`account-about` means the platform says where an account is based (country or region). The X adapter reads it
with `AboutAccountQuery` through `createAboutSource(client, { store })`: one account at a time, paced, saved two
weeks in the given store, urgent lookups (an opened profile card, the post author) first. Lookups for replies keep
to a budget and leave X's last few requests (from its `x-rate-limit-*` headers, when the browser exposes them) to
urgent ones; after a rate limit, lookups wait for X's reset (or back off) and resume on their own. The view asks
for the first replies of a post, then only for those the reader points at. Clips and replies carry the `lang` X
detected, which the player uses to offer a translation.

Interfaces show a control only when the active platform declares it. The phone remote already does this: the
desktop reports `platform: { id, name, capabilities }` in its status and the phone hides the Discover, Replies and
Screens views and the post actions the platform does not declare. Declare a capability only when the adapter
really implements it.

### Normalized content

Adapters map their payloads to `Publication` / `MediaItem` / `Comment` at their boundary
(`toPublication(clip)` in the X adapter). Identifiers are scoped by platform with `contentKey({ platform, id })`
(`x:1234`), so storage for future features (notes, collections, history) never mixes platforms. Counts that a
platform does not report stay `undefined`: never invent a value.

### Media policy

`createMediaPolicy({ videoHosts, imageHosts, videoPath? })` accepts only `https:` URLs on the exact hosts, on the
default port, without credentials. Every boundary that receives a media URL from an untrusted context checks it
against the policy of its platform. Adding a platform never widens another platform's policy, and the relay must
never become a generic proxy: it only fetches URLs that a platform's `PlatformDelivery` accepts (today X's
`video.twimg.com` files, `packages/adapters/x/src/delivery.ts`), from public addresses only, and receivers never name a
URL (opaque ids, `apps/relay/src/media/`).

## Adding a platform (checklist)

1. **Respect the platform.** Only use content the signed-in user can already see in their browser. Do not bypass
   DRM, paywalls, rate limits or access restrictions, and check the platform's terms.
2. **Create `packages/adapters/<id>`** with a `PlatformAdapter` and its descriptor. Start with `playback` and
   `navigation`; add capabilities one by one.
3. **Run the contract** from your tests:

   ```ts
   assert.deepEqual(adapterContractProblems(myAdapter, { publication: 'abc', handle: 'someone' }), []);
   ```

   It checks the descriptor, that URLs stay on the platform's origins, that `matches()` rejects foreign pages and
   that the media policy refuses plain HTTP, credentials and lookalike hosts. `platform-sdk/test/fixture-adapter.ts`
   is a minimal example.
4. **Find media without slowing the page.** X needs a MAIN-world observer at `document_start` because its video
   URLs only travel in API responses; other platforms may expose them in the DOM. Keep MAIN-world code tiny and free
   of extension APIs, and validate everything it posts in the ISOLATED world.
5. **Wire the extension.** Add the origins to the content-script `matches` in `apps/extension`, register the adapter
   in the popup's registry (`createPlatformRegistry([xAdapter, myAdapter])`) and give the player the adapter's feed,
   actions and reply source. Host permissions must stay minimal: one entry per origin, nothing broader.
6. **External screens.** Only if the platform supports `external-playback`: export a `PlatformDelivery`
   (`createPlatformDelivery({ platformId, hosts, paths, segmentPath?, keepQuery? })`) and a function that turns your
   media into `MediaDescriptor`s (renditions with container, codec, size, bitrate when known, and
   `restrictions.external: 'forbidden'` for content the platform does not allow elsewhere). Register the policy in
   the relay (`createRemoteServer({ platforms: [xDelivery, yourDelivery] })`) and send descriptors in the player
   status. The relay does the rest — registry, planning, ranges, cache, prefetch, sync — so an adapter never writes
   streaming code. `mediaDescriptorProblems(descriptor, delivery)` checks a descriptor in your tests; see
   `packages/core/test/media-engine.test.ts` for a synthetic platform and [MEDIA-ENGINE.md](MEDIA-ENGINE.md).
7. **Tests.** Unit tests for parsing, a contract test, and a synthetic site in `tests/e2e/support` like
   `x-site.ts` (never the real platform).
8. **Docs.** Add the platform to the README table only when it ships.

## Not done yet

The player view and `core/deck.ts` still consume the `Clip` model (`packages/protocol/src/clip.ts`), which is the
X adapter's working shape (with a platform-neutral `postId`). A second platform will either produce `Clip` values or
move the deck to `MediaItem`; the second option is the cleaner one and is expected to come with the first new
adapter, when real requirements are known.
