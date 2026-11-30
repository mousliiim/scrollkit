/** Default TCP port of the local relay. Existing phones and screens bookmark addresses on this port. */
export const REMOTE_PORT = 4781;
export const REMOTE_ORIGIN = `http://127.0.0.1:${REMOTE_PORT}`;
/** Optional host permission requested by the popup before the extension talks to the relay. */
export const REMOTE_PERMISSION = 'http://127.0.0.1/*';
/** Header that marks desktop (extension) requests to the relay. */
export const DESKTOP_HEADER = 'X-ScrollKit-Desktop';
/** Response header that identifies one relay process (used by the LAN reachability probe). */
export const RELAY_INSTANCE_HEADER = 'X-ScrollKit-Relay';

export const MAX_TOPIC_LENGTH = 120;
export const POST_ACTIONS = ['like', 'bookmark', 'repost'] as const;
export type PostAction = (typeof POST_ACTIONS)[number];

export const SITE = 'https://x.com';
export const X_API_ORIGIN = 'https://api.x.com';
export const VIDEO_HOST = 'video.twimg.com';
export const IMAGE_HOST = 'pbs.twimg.com';

/** Playback speed bounds shared by the player, the remote and the screen. */
export const MIN_RATE = 0.25;
export const MAX_RATE = 2;

/** Fullscreen comment card settings: [minimum, maximum, default], all multiples of 5 from the minimum. */
export const COMMENT_SETTINGS = {
  'comment-size': [50, 140, 100],
  'comment-transparency': [0, 90, 30],
  'comment-speed': [25, 200, 75],
} as const;
export type CommentSetting = keyof typeof COMMENT_SETTINGS;

/** Channel of MAIN-world observer messages (window.postMessage). */
export const OBSERVER_CHANNEL = 'scrollkit.timeline.v1';

/** Channels of messages between extension contexts (chrome.runtime / chrome.tabs). */
export const CHANNELS = {
  popup: 'scrollkit.popup',
  remote: 'scrollkit.remote',
  remoteSetup: 'scrollkit.remote.setup',
  remotePoll: 'scrollkit.remote.poll',
  window: 'scrollkit.window',
  search: 'scrollkit.search.native',
  bookmark: 'scrollkit.bookmark.native',
} as const;

/** URL fragments that turn an X tab opened by the service worker into a helper tab. */
export const SEARCH_MARKER = '#scrollkit-video-search';
export const BOOKMARK_MARKER = '#scrollkit-bookmark';
