import type { ReplySource } from '@scrollkit/core';
import type { XClient } from './client';
import { findPost, identity, postStats } from './model';
import { extractReplies } from './replies';

/** Loads replies through `TweetDetail` and reports the post's own engagement and author found in the payload. */
export function createReplySource(client: Pick<XClient, 'detail'>): ReplySource {
  return {
    async load(id, cursor, known) {
      const data = await client.detail(id, cursor);
      const tweet = findPost(data, id);
      const author = tweet ? identity(tweet) : undefined;
      return {
        page: extractReplies(data, id, known),
        stats: tweet ? postStats(tweet) : undefined,
        author: author?.handle ? author : undefined,
      };
    },
  };
}
