/**
 * X as a ScrollKit platform: descriptor, capabilities, URL rules, media policy and the mapping of its
 * clips to the normalized content of the platform SDK. Runtime pieces (network observer, GraphQL client,
 * feed, actions, replies) live next to this file and are wired by the extension.
 */

import {
  type ContentId,
  createMediaPolicy,
  type MediaItem,
  type PlatformAdapter,
  type PlatformDescriptor,
  type Publication,
} from '@scrollkit/platform-sdk';
import { type Clip, IMAGE_HOST, isHandle, SITE, VIDEO_HOST } from '@scrollkit/protocol';
import { postURL } from './model';
import { postReference } from './selection';

export const X_PLATFORM_ID = 'x';

export const xDescriptor: PlatformDescriptor = {
  id: X_PLATFORM_ID,
  name: 'X',
  origins: [SITE],
  capabilities: [
    'playback',
    'navigation',
    'discovery',
    'search',
    'shuffle',
    'comments',
    'auto-scroll',
    'like',
    'repost',
    'bookmark',
    'download',
    'share',
    'external-playback',
    'captions',
    'quality',
    'account-about',
  ],
};

export const xMediaPolicy = createMediaPolicy({ videoHosts: [VIDEO_HOST], imageHosts: [IMAGE_HOST] });

export const xAdapter: PlatformAdapter = {
  descriptor: xDescriptor,
  media: xMediaPolicy,
  matches: url => url.origin === SITE,
  publicationFromURL: url => (url.origin === SITE ? postReference(url.pathname).postId : undefined),
  publicationURL: postURL,
  profileURL: handle => `${SITE}/${isHandle(handle) ? handle : ''}`,
};

export const xContentId = (postId: string): ContentId => ({ platform: X_PLATFORM_ID, id: postId });

/** Normalized view of an X clip (one video of a post). Missing counts stay missing. */
export function toPublication(clip: Clip): Publication {
  const content = xContentId(clip.postId);
  const media: MediaItem = {
    content,
    index: clip.mediaIndex ?? 0,
    sources: clip.variants.map(({ url, label }) => ({ url, label })),
    poster: clip.poster || undefined,
    captions: clip.captionPlaylist,
    restricted: clip.screenRestricted === true,
  };
  return {
    content,
    author: { id: clip.userId, handle: clip.user, name: clip.name, avatar: clip.avatar || undefined },
    text: clip.text || undefined,
    publishedAt: clip.date || undefined,
    url: postURL(clip.postId),
    stats: {
      likes: clip.stats?.likeCount,
      reposts: clip.stats?.repostCount,
      bookmarks: clip.stats?.bookmarkCount,
      replies: clip.replyCount ?? clip.stats?.replyCount,
      liked: clip.stats?.like,
      reposted: clip.stats?.repost,
      bookmarked: clip.stats?.bookmark,
    },
    media: [media],
  };
}
