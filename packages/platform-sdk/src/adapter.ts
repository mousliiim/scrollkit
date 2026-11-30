import type { PlatformCapability } from './capabilities';
import type { PlatformId } from './content';
import type { MediaPolicy } from './media-policy';

/** Static description of a platform: enough for the popup, the remote and the registry. */
export interface PlatformDescriptor {
  id: PlatformId;
  /** Public product name of the platform. */
  name: string;
  /** HTTPS origins where the adapter runs (content-script matches are derived from them). */
  origins: readonly string[];
  capabilities: readonly PlatformCapability[];
}

/**
 * One social platform. The adapter owns every platform-specific detail (URLs, payload formats, network
 * observation, actions); the player engine, the relay and the interfaces only see normalized content and
 * capabilities. Runtime pieces that need a page (network observer, client, feed, actions) are created by
 * the adapter package itself and wired by the extension; this interface holds what every context can use.
 */
export interface PlatformAdapter {
  readonly descriptor: PlatformDescriptor;
  /** Media hosts this platform may load; nothing outside them reaches a player or the relay. */
  readonly media: MediaPolicy;
  /** True when a page URL belongs to the platform. */
  matches(url: URL): boolean;
  /** The publication a page URL points to, if any. */
  publicationFromURL(url: URL): string | undefined;
  /** Canonical public URL of a publication. */
  publicationURL(id: string): string;
  /** Public profile URL of an account handle. */
  profileURL(handle: string): string;
}
