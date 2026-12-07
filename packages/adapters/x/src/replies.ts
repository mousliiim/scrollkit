/** Replies of a conversation (`TweetDetail` payloads). */
import type { PostStats } from '@scrollkit/protocol';
import { at, list, record, type UnknownRecord } from './json';
import { type Identity, identity, isPostId, postDate, postLanguage, postStats, postText } from './model';

export interface Reply extends Identity {
  id: string;
  /** True when it answers another reply rather than the post itself. */
  nested: boolean;
  /** Language X detected for the text. */
  lang: string | undefined;
  text: string;
  likeCount: number | undefined;
  repostCount: number | undefined;
  bookmarkCount: number | undefined;
  date: string;
  /** State of the reply on X for the signed-in account, with its counts (for like, repost and bookmark). */
  stats: PostStats;
}

export interface RepliesPage {
  replies: Reply[];
  cursor: string | undefined;
}

interface Candidate {
  tweet: UnknownRecord;
  parent: string;
}

/**
 * Extracts the replies that belong to the conversation of `postId` (direct answers and answers to known
 * replies), in payload order, with the `Bottom` cursor of the next page. Returns null for other payloads.
 */
export function extractReplies(json: unknown, postId: string, knownReplies?: ReadonlyMap<string, unknown>): RepliesPage | null {
  const instructions = at(json, 'data', 'threaded_conversation_with_injections_v2', 'instructions');
  if (!Array.isArray(instructions)) return null;

  const candidates = new Map<string, Candidate>();
  let cursor: string | undefined;

  function readItem(item: unknown): void {
    const result = at(item, 'tweet_results', 'result');
    const tweet = record(at(result, 'tweet') || result);
    if (!tweet) return;
    const id = tweet.rest_id || at(tweet, 'legacy', 'id_str');
    const parent =
      at(tweet, 'legacy', 'in_reply_to_status_id_str') ||
      at(tweet, 'reply_to_results', 'rest_id') ||
      at(tweet, 'reply_to_results', 'result', 'rest_id');
    if (isPostId(id) && id !== postId && isPostId(parent)) candidates.set(id, { tweet, parent });
  }

  for (const instruction of instructions) {
    const entries = at(instruction, 'entries');
    const single = at(instruction, 'entry');
    for (const entry of Array.isArray(entries) ? entries : single ? [single] : []) {
      const content = at(entry, 'content');
      const continuation = at(content, 'content') || content;
      const type = at(continuation, 'cursorType') ?? at(continuation, 'cursor_type');
      const value = at(continuation, 'value');
      if (type === 'Bottom' && typeof value === 'string') cursor = value;
      readItem(at(content, 'itemContent') || at(content, 'content'));
      for (const item of list(at(content, 'items'))) readItem(at(item, 'item', 'itemContent') || at(item, 'item', 'content'));
    }
    const moduleItems = at(instruction, 'moduleItems') || at(instruction, 'module_items');
    for (const item of list(moduleItems)) readItem(at(item, 'item', 'itemContent') || at(item, 'item', 'content'));
  }

  function isReply({ tweet, parent }: Candidate): boolean {
    if (at(tweet, 'legacy', 'conversation_id_str') === postId) return true;
    const visited = new Set<string>();
    let current: string | undefined = parent;
    while (current && !visited.has(current)) {
      if (current === postId || knownReplies?.has(current)) return true;
      visited.add(current);
      current = candidates.get(current)?.parent;
    }
    return false;
  }

  const replies: Reply[] = [];
  for (const [id, candidate] of candidates) {
    if (!isReply(candidate)) continue;
    const { tweet, parent } = candidate;
    const stats = postStats(tweet);
    replies.push({
      id,
      nested: parent !== postId,
      ...identity(tweet),
      text: postText(
        at(tweet, 'note_tweet', 'note_tweet_results', 'result', 'text') ??
          at(tweet, 'details', 'full_text') ??
          at(tweet, 'legacy', 'full_text'),
      ),
      lang: postLanguage(tweet),
      likeCount: stats.likeCount,
      repostCount: stats.repostCount,
      bookmarkCount: stats.bookmarkCount,
      date: postDate(tweet),
      stats,
    });
  }
  return { replies, cursor };
}
