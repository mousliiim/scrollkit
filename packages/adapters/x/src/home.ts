/**
 * Posts of the reader's X home timeline (`HomeTimeline` payloads), in timeline order: text, photos, videos, the
 * original of a repost and the quoted post. Ads (promoted entries) are left out. Read when the reader opens the
 * X feed panel of the player, never in the background.
 */
import { type Clip, imageURL, type PostStats } from '@scrollkit/protocol';
import { at, list, record, text, type UnknownRecord } from './json';
import { extractVideos, identity, isPostId, postDate, postLanguage, postStats, postText } from './model';

export interface HomeMedia {
  kind: 'photo' | 'video' | 'gif';
  /** The picture, or the poster of a video, in X's small rendition. */
  image: string;
  width: number | undefined;
  height: number | undefined;
}

export interface HomeQuote {
  id: string;
  handle: string;
  name: string;
  text: string;
}

export interface HomePost {
  id: string;
  handle: string;
  name: string;
  avatar: string;
  verified: boolean;
  verifiedType: 'business' | 'government' | undefined;
  /** The author's profile as the timeline sends it (bio, counts, banner…), for the profile card. */
  bio: string;
  followers: number | undefined;
  following: number | undefined;
  joined: string | undefined;
  location: string | undefined;
  banner: string | undefined;
  text: string;
  lang: string | undefined;
  date: string;
  stats: PostStats;
  media: HomeMedia[];
  /** Playable videos of the post (GIFs included), to watch in the player. */
  clips: Clip[];
  /** Display name of the account that reposted it into the timeline. */
  repostedBy: string | undefined;
  quote: HomeQuote | undefined;
}

export interface HomePage {
  posts: HomePost[];
  cursor: string | undefined;
}

/** A post result, unwrapped from X's visibility wrapper. */
function unwrap(value: unknown): UnknownRecord | undefined {
  const result = record(value);
  if (!result) return undefined;
  return result.__typename === 'TweetWithVisibilityResults' ? record(result.tweet) : result;
}

const bodyOf = (tweet: unknown) =>
  postText(at(tweet, 'note_tweet', 'note_tweet_results', 'result', 'text') || at(tweet, 'legacy', 'full_text'));

function mediaOf(tweet: unknown): HomeMedia[] {
  return list(at(tweet, 'legacy', 'extended_entities', 'media')).flatMap(item => {
    const type = at(item, 'type') ?? (at(item, 'video_info') ? 'video' : 'photo');
    const kind = type === 'photo' ? 'photo' : type === 'video' ? 'video' : type === 'animated_gif' ? 'gif' : undefined;
    const url = imageURL(at(item, 'media_url_https'));
    if (!kind || !url) return [];
    const width = at(item, 'original_info', 'width');
    const height = at(item, 'original_info', 'height');
    return [
      {
        kind,
        image: `${url}?name=small`,
        width: typeof width === 'number' && width > 0 ? width : undefined,
        height: typeof height === 'number' && height > 0 ? height : undefined,
      },
    ];
  });
}

function postOf(outer: UnknownRecord): HomePost | undefined {
  const repost = unwrap(at(outer, 'legacy', 'retweeted_status_result', 'result'));
  const tweet = repost ?? outer;
  const id = at(tweet, 'rest_id') || at(tweet, 'legacy', 'id_str');
  if (!isPostId(id)) return undefined;
  const author = identity(tweet);
  if (!author.handle) return undefined;
  const quoted = unwrap(at(tweet, 'quoted_status_result', 'result'));
  const quotedId = at(quoted, 'rest_id');
  const quotedAuthor = quoted ? identity(quoted) : undefined;
  return {
    id,
    handle: author.handle,
    name: author.name,
    avatar: author.avatar,
    verified: author.verified,
    verifiedType: author.verifiedType,
    bio: author.bio,
    followers: author.followers,
    following: author.following,
    joined: author.joined || undefined,
    location: author.location || undefined,
    banner: author.banner || undefined,
    text: bodyOf(tweet),
    lang: postLanguage(tweet),
    date: postDate(tweet),
    stats: postStats(tweet),
    media: mediaOf(tweet),
    // Videos of this post only (not of the quoted one).
    clips: extractVideos({ ...tweet, quoted_status_result: undefined }).filter(clip => clip.postId === id),
    repostedBy: repost ? identity(outer).name || undefined : undefined,
    quote:
      quoted && isPostId(quotedId) && quotedAuthor?.handle
        ? { id: quotedId, handle: quotedAuthor.handle, name: quotedAuthor.name, text: bodyOf(quoted) }
        : undefined,
  };
}

/** Item contents of a timeline entry: a single post, or the posts of a conversation module. */
function itemContents(entry: unknown): unknown[] {
  const content = at(entry, 'content');
  const single = at(content, 'itemContent');
  if (single) return [single];
  return list(at(content, 'items')).map(item => at(item, 'item', 'itemContent'));
}

/** Posts of a home timeline page, in order, without ads or duplicates, with the `Bottom` cursor. */
export function extractHomePosts(json: unknown): HomePage | null {
  const instructions =
    at(json, 'data', 'home', 'home_timeline_urt', 'instructions') ?? at(json, 'data', 'timeline', 'instructions');
  if (!Array.isArray(instructions)) return null;
  const posts = new Map<string, HomePost>();
  let cursor: string | undefined;
  for (const instruction of instructions) {
    for (const entry of [...list(at(instruction, 'entries')), at(instruction, 'entry')]) {
      if (at(entry, 'content', 'cursorType') === 'Bottom') cursor = text(at(entry, 'content', 'value')) ?? cursor;
      for (const content of itemContents(entry)) {
        const type = at(content, 'itemType');
        if (at(content, 'promotedMetadata') || (type !== undefined && type !== 'TimelineTweet')) continue;
        const tweet = unwrap(at(content, 'tweet_results', 'result'));
        const post = tweet ? postOf(tweet) : undefined;
        if (post && !posts.has(post.id)) posts.set(post.id, post);
      }
    }
  }
  return { posts: [...posts.values()], cursor };
}
