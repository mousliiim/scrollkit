import type { ReplySource } from '@scrollkit/core';
import type { XClient } from './client';
import { findPost, postStats } from './model';
import { extractReplies } from './replies';

/** Loads replies through `TweetDetail` and reports the post's own engagement found in the payload. */
export function createReplySource(client: Pick<XClient, 'detail'>): ReplySource {
  return {
    async load(id, cursor, known) {
      const data = await client.detail(id, cursor);
      const tweet = findPost(data, id);
      return { page: extractReplies(data, id, known), stats: tweet ? postStats(tweet) : undefined };
    },
  };
}
