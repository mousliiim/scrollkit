/**
 * A local stand-in for x.com used by end-to-end tests: pages, the JavaScript bundle the extension reads
 * operation ids from, GraphQL responses (timelines, mixers, replies, search, mutations) and media.
 * Nothing reaches the real X. Data is synthetic.
 */
import { readFileSync } from 'node:fs';
import type { BrowserContext, Route } from '@playwright/test';

const media = (name: string) => readFileSync(new URL(`../../fixtures/media/${name}.webm`, import.meta.url));
const CLIPS = [media('clip-a'), media('clip-b'), media('clip-c')];
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

export interface Tweet {
  id: string;
  handle: string;
  name: string;
  text: string;
  likes: number;
  replies?: number;
  reposts?: number;
  bookmarks?: number;
  clip: number;
  /** Length X reports for the video, in milliseconds (`video_info.duration_millis`); none when absent, like GIFs. */
  duration?: number;
  /** Language of the subtitles X serves for the video (HLS master with a WebVTT rendition); none when absent. */
  subtitles?: string;
  /** Language X detected for the text ('en' by default). */
  lang?: string;
}

export interface Reply {
  id: string;
  handle: string;
  name: string;
  text: string;
  likes?: number;
  /** The reply it answers (a nested reply); the post itself by default. */
  parent?: string;
  /** X date format, for example `Wed Nov 27 11:00:00 +0000 2026`. */
  date?: string;
  /** Language X detected ('en' by default). */
  lang?: string;
}

/** Profile details of an account, served in conversations and by "About this account". */
export interface Account {
  /** Where X places the account (country or region, in English); no "About this account" data when absent. */
  basedIn?: string;
  /** False when X flags the location as possibly inaccurate. */
  accurate?: boolean;
  source?: string;
  location?: string;
  followers?: number;
  following?: number;
  verified?: boolean;
  /** Gold (organizations) or grey (governments) check mark, sent in X's current `verification` format. */
  verifiedType?: 'Business' | 'Government';
  /** X date format. */
  joined?: string;
}

export const ACCOUNTS: Record<string, Account> = {
  alice: {
    basedIn: 'France',
    location: 'Lyon',
    followers: 1200,
    following: 80,
    verified: true,
    joined: 'Thu Oct 01 10:00:00 +0000 2020',
  },
  replier: { basedIn: 'Japan', followers: 45, following: 300 },
  second: { basedIn: 'North America', accurate: false, source: 'United States App Store', verifiedType: 'Business' },
};

/** Data served by the synthetic site; every field defaults to the fixtures of the browser tests. */
export interface XSiteOptions {
  /** Profile details by handle (see {@link ACCOUNTS}). */
  accounts?: Record<string, Account>;
  home?: Tweet[];
  mixer?: Tweet[];
  search?: Tweet[];
  replies?: Reply[];
  /** Media bodies, indexed by {@link Tweet.clip}. */
  clips?: Buffer[];
  /** Images for pbs.twimg.com requests (avatars, posters); a 1×1 PNG otherwise. */
  image?: (url: URL) => { body: Buffer | string; contentType: string } | undefined;
  /** Neutral page styling and post text around the videos (screenshots); bare markup otherwise. */
  styled?: boolean;
}

const STYLED_PAGE = `<style>
  body { margin: 0; background: #f7f7f7; color: #1a1a1a; font: 15px/1.45 system-ui, sans-serif; }
  main { max-width: 600px; margin: 0 auto; padding: 72px 16px 40px; display: grid; gap: 16px; }
  main > a { display: none; }
  article { padding: 14px 16px; border: 1px solid #e3e3e3; border-radius: 14px; background: #fff; }
  article header { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
  article header img { width: 36px; height: 36px; border-radius: 50%; }
  article header b { display: block; } article header small { color: #707070; }
  article > a { display: none; }
  article p { margin: 0 0 10px; }
  [data-testid="videoComponent"] { width: 100% !important; height: 320px !important; overflow: hidden; border-radius: 12px; background: #000; }
  [data-testid="videoComponent"] video { width: 100%; height: 100%; object-fit: cover; }
  article > div:last-child { display: none; }
</style>`;

export const HOME_TWEETS: Tweet[] = [
  { id: '1001', handle: 'alice', name: 'Alice', text: 'First fixture video', likes: 12, replies: 2, clip: 0, subtitles: 'ru' },
  { id: '1002', handle: 'bob', name: 'Bob', text: 'Second fixture video', likes: 7, clip: 1, subtitles: 'ru' },
  { id: '1003', handle: 'carol', name: 'Carol', text: 'Third fixture video', likes: 3, clip: 2 },
];
export const MIXER_TWEETS: Tweet[] = [
  { id: '2001', handle: 'dave', name: 'Dave', text: 'Mixer video one', likes: 1, clip: 1 },
  { id: '2002', handle: 'erin', name: 'Erin', text: 'Mixer video two', likes: 2, clip: 2 },
];
export const SEARCH_TWEETS: Tweet[] = [
  { id: '4001', handle: 'sam', name: 'Sam', text: 'Search result one', likes: 4, clip: 0 },
  { id: '4002', handle: 'sue', name: 'Sue', text: 'Search result two', likes: 5, clip: 1 },
];

const videoURL = (id: string, size: string) => `https://video.twimg.com/ext_tw_video/${id}/pu/vid/${size}/clip.mp4?tag=12`;
const clipOf = new Map<string, number>([...HOME_TWEETS, ...MIXER_TWEETS, ...SEARCH_TWEETS].map(tweet => [tweet.id, tweet.clip]));

/** The `user_results.result` of an account, with the profile details of {@link Account}. */
function userJSON(id: string, handle: string, name: string, account: Account | undefined, bio = ''): unknown {
  return {
    rest_id: id,
    ...(account?.verified && { is_blue_verified: true }),
    ...(account?.verifiedType && { verification: { is_blue_verified: false, verified_type: account.verifiedType } }),
    core: { screen_name: handle, name, ...(account?.joined && { created_at: account.joined }) },
    avatar: { image_url: `https://pbs.twimg.com/profile_images/${id.replace(/^9/, '')}/face_normal.png` },
    ...(account?.location && { location: { location: account.location } }),
    legacy: {
      followers_count: account?.followers ?? 120,
      ...(account?.following !== undefined && { friends_count: account.following }),
      description: bio,
    },
  };
}

function aboutJSON(account: Account | undefined, handle: string): unknown {
  if (!account?.basedIn) return { data: { user_result_by_screen_name: { result: { core: { screen_name: handle } } } } };
  return {
    data: {
      user_result_by_screen_name: {
        result: {
          __typename: 'User',
          core: { screen_name: handle, ...(account.joined && { created_at: account.joined }) },
          about_profile: {
            account_based_in: account.basedIn,
            location_accurate: account.accurate ?? true,
            ...(account.source && { source: account.source }),
            username_changes: { count: '0' },
          },
        },
      },
    },
  };
}

export function tweetJSON(tweet: Tweet, accounts: Record<string, Account> = ACCOUNTS): unknown {
  return {
    __typename: 'Tweet',
    rest_id: tweet.id,
    core: {
      user_results: {
        result: userJSON(`9${tweet.id}`, tweet.handle, tweet.name, accounts[tweet.handle], `${tweet.name}'s fixture profile`),
      },
    },
    legacy: {
      id_str: tweet.id,
      created_at: 'Wed Nov 27 10:24:00 +0000 2026',
      full_text: `${tweet.text} https://t.co/abc`,
      lang: tweet.lang ?? 'en',
      favorited: false,
      retweeted: false,
      bookmarked: false,
      favorite_count: tweet.likes,
      retweet_count: tweet.reposts ?? 1,
      ...(tweet.bookmarks !== undefined && { bookmark_count: tweet.bookmarks }),
      reply_count: tweet.replies ?? 0,
      conversation_id_str: tweet.id,
      extended_entities: {
        media: [
          {
            id_str: `m${tweet.id}`,
            media_url_https: `https://pbs.twimg.com/ext_tw_video_thumb/${tweet.id}/pu/img/poster.jpg`,
            video_info: {
              ...(tweet.duration !== undefined && { duration_millis: tweet.duration }),
              variants: [
                { content_type: 'video/mp4', url: videoURL(tweet.id, '720x1280'), bitrate: 2176000 },
                { content_type: 'video/mp4', url: videoURL(tweet.id, '320x568'), bitrate: 632000 },
                ...(tweet.subtitles
                  ? [
                      {
                        content_type: 'application/x-mpegURL',
                        url: `https://video.twimg.com/ext_tw_video/${tweet.id}/pu/pl/master.m3u8?tag=12&subs=${tweet.subtitles}`,
                      },
                    ]
                  : []),
              ],
            },
          },
        ],
      },
    },
  };
}

const timeline = (tweets: Tweet[], cursor?: string) => ({
  data: {
    timeline: {
      instructions: [
        {
          entries: [
            ...tweets.map(tweet => ({ content: { itemContent: { tweet_results: { result: tweetJSON(tweet) } } } })),
            ...(cursor ? [{ content: { cursorType: 'Bottom', value: cursor } }] : []),
          ],
        },
      ],
    },
  },
});

export const REPLIES: Reply[] = [
  { id: '5001', handle: 'replier', name: 'Replier', text: 'A fixture reply that is readable' },
  { id: '5002', handle: 'second', name: 'Second', text: 'Une autre réponse de test', lang: 'fr' },
];

function conversation(focal: string, tweets: Tweet[], replies: Reply[], accounts: Record<string, Account>): unknown {
  const reply = (item: Reply) => ({
    content: {
      itemContent: {
        tweet_results: {
          result: {
            rest_id: item.id,
            core: { user_results: { result: userJSON(`9${item.id}`, item.handle, item.name, accounts[item.handle]) } },
            legacy: {
              id_str: item.id,
              conversation_id_str: focal,
              in_reply_to_status_id_str: item.parent ?? focal,
              full_text: item.text,
              lang: item.lang ?? 'en',
              favorite_count: item.likes ?? 3,
              created_at: item.date ?? 'Wed Nov 27 11:00:00 +0000 2026',
            },
          },
        },
      },
    },
  });
  const tweet = tweets.find(item => item.id === focal);
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            entries: [
              ...(tweet ? [{ content: { itemContent: { tweet_results: { result: tweetJSON(tweet, accounts) } } } }] : []),
              ...replies.map(reply),
            ],
          },
        ],
      },
    },
  };
}

/** Operation ids and the bearer token, in the format X's bundles use. */
const BUNDLE = [
  'const auth = "Bearer e2e-fixture-token";',
  ...[
    ['tvmixer', 'TVHomeMixer', 'query'],
    ['mediamixer', 'MediaTabVideoMixer', 'query'],
    ['immersive', 'ImmersiveMedia', 'query'],
    ['detail', 'TweetDetail', 'query'],
    ['search', 'SearchTimeline', 'query'],
    ['about', 'AboutAccountQuery', 'query'],
    ['fav', 'FavoriteTweet', 'mutation'],
    ['unfav', 'UnfavoriteTweet', 'mutation'],
    ['rt', 'CreateRetweet', 'mutation'],
    ['unrt', 'DeleteRetweet', 'mutation'],
    ['bm', 'CreateBookmark', 'mutation'],
    ['unbm', 'DeleteBookmark', 'mutation'],
  ].map(
    ([id, name, type]) =>
      `e.exports={queryId:"${id}",operationName:"${name}",operationType:"${type}",metadata:{featureSwitches:["flag"],fieldToggles:[]}};`,
  ),
].join('\n');

function page(title: string, script: string, body = '', head = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}
<script>window.__observerAtStart = window.fetch.name;</script>
<script src="https://abs.twimg.com/responsive-web/client-web/main.e2e.js"></script>
</head><body><main>${body}</main><script>${script}</script></body></html>`;
}

const article = (tweet: Tweet, styled = false) => `<article>${
  styled
    ? `<header><img alt="" src="https://pbs.twimg.com/profile_images/${tweet.id}/face_normal.png"><div><b>${tweet.name}</b><small>@${tweet.handle}</small></div></header><p>${tweet.text}</p>`
    : ''
}<a href="/${tweet.handle}/status/${tweet.id}"><time>now</time></a>
<div data-testid="videoComponent" style="position:relative;width:240px;height:160px">
<video muted playsinline${styled ? ' autoplay loop' : ''} poster="https://pbs.twimg.com/ext_tw_video_thumb/${tweet.id}/pu/img/poster.jpg" src="${videoURL(tweet.id, '320x568')}"></video></div>
<div><button data-testid="like">like</button><button data-testid="bookmark" data-bookmark-id="${tweet.id}">bookmark</button></div></article>`;

const HOME_SCRIPT = `
fetch('/i/api/graphql/home/HomeTimeline?variables=' + encodeURIComponent('{"count":20}') + '&features=%7B%7D');
document.addEventListener('click', event => {
  const bookmark = event.target.closest('button[data-bookmark-id]');
  if (bookmark) {
    const enabled = bookmark.dataset.testid === 'bookmark';
    const operation = enabled ? 'bm/CreateBookmark' : 'unbm/DeleteBookmark';
    fetch('/i/api/graphql/' + operation, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variables: { tweet_id: bookmark.dataset.bookmarkId } }),
    }).then(response => {
      if (response.ok) bookmark.dataset.testid = enabled ? 'removeBookmark' : 'bookmark';
    });
  }
  const link = event.target.closest('a[data-spa]');
  if (!link) return;
  event.preventDefault();
  history.pushState({}, '', link.getAttribute('href'));
});`;

const SEARCH_SCRIPT = `
let cursor;
function load() {
  const params = new URLSearchParams(location.search);
  const variables = { rawQuery: params.get('q'), count: 20, ...(cursor && { cursor }) };
  fetch('/i/api/graphql/search/SearchTimeline?variables=' + encodeURIComponent(JSON.stringify(variables)))
    .then(response => response.json()).then(data => {
      const entries = data.data.timeline.instructions[0].entries;
      const bottom = entries.find(entry => entry.content.cursorType === 'Bottom');
      cursor = bottom && bottom.content.value;
      const spacer = document.createElement('article');
      spacer.style.height = '3000px';
      document.querySelector('main').append(spacer);
    });
}
load();
let last = 0;
window.addEventListener('scroll', () => {
  if (cursor && scrollY > last + 500) { last = scrollY; load(); }
});`;

export interface XSite {
  /** GraphQL operations requested by the page or the extension, in order. */
  requests: { name: string; method: string; body?: unknown; url: URL }[];
}

/**
 * Media bytes as video.twimg.com serves them: byte ranges, and CORS for x.com only (`vary: origin`), which lets a
 * CORS-enabled video element read a frame (the capture tool) while the player's own videos stay plain loads.
 */
function respondMedia(route: Route, body: Buffer): Promise<void> {
  const origin = route.request().headers().origin;
  const cors: Record<string, string> =
    origin === 'https://x.com' ? { 'access-control-allow-origin': origin, vary: 'origin' } : { vary: 'origin' };
  const range = route.request().headers().range;
  const match = range?.match(/^bytes=(\d+)-(\d*)$/);
  if (!match) {
    return route.fulfill({ status: 200, body, headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', ...cors } });
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  return route.fulfill({
    status: 206,
    body: body.subarray(start, end + 1),
    headers: {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${body.length}`,
      ...cors,
    },
  });
}

/** X's subtitle files: a master playlist naming one WebVTT rendition, its playlist, then the cues (every second). */
function subtitleFile(url: URL): string | undefined {
  if (url.pathname.endsWith('/master.m3u8')) {
    const lang = url.searchParams.get('subs') ?? 'en';
    return `#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="${lang}",NAME="Subtitles",DEFAULT=YES,URI="subs.m3u8"\n`;
  }
  if (url.pathname.endsWith('/subs.m3u8'))
    return '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nsubs-0.vtt\n#EXT-X-ENDLIST\n';
  if (url.pathname.endsWith('/subs-0.vtt')) {
    const cues = Array.from({ length: 10 }, (_, second) => `00:0${second}.000 --> 00:0${second}.900\nРеплика ${second}`);
    return `WEBVTT\n\n${cues.join('\n\n')}\n`;
  }
  return undefined;
}

/** The fixture clip served for a video.twimg.com URL. */
export function clipForURL(url: string): Buffer {
  const id = url.match(/ext_tw_video\/(\d+)\//)?.[1];
  return CLIPS[clipOf.get(id ?? '') ?? 0] ?? CLIPS[0];
}

export async function installXSite(context: BrowserContext, options: XSiteOptions = {}): Promise<XSite> {
  const site: XSite = { requests: [] };
  const home = options.home ?? HOME_TWEETS;
  const mixer = options.mixer ?? MIXER_TWEETS;
  const search = options.search ?? SEARCH_TWEETS;
  const replies = options.replies ?? REPLIES;
  const accounts = options.accounts ?? ACCOUNTS;
  const all = [...home, ...mixer, ...search];
  const clips = options.clips ?? CLIPS;
  const clipFor = (url: string) => {
    const id = url.match(/ext_tw_video\/(\d+)\//)?.[1];
    const tweet = all.find(item => item.id === id);
    return clips[tweet?.clip ?? 0] ?? clips[0] ?? CLIPS[0];
  };
  await context.addCookies([
    { name: 'ct0', value: 'e2e-csrf', domain: '.x.com', path: '/', secure: true, sameSite: 'Lax' },
    { name: 'twid', value: 'u%3D777', domain: '.x.com', path: '/', secure: true, sameSite: 'Lax' },
  ]);
  await context.route('https://abs.twimg.com/**', route =>
    route.fulfill({ body: BUNDLE, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } }),
  );
  await context.route('https://pbs.twimg.com/**', route => {
    const image = options.image?.(new URL(route.request().url()));
    return route.fulfill(image ?? { body: PIXEL, contentType: 'image/png' });
  });
  await context.route('https://video.twimg.com/**', route => {
    const url = new URL(route.request().url());
    const text = subtitleFile(url);
    if (text !== undefined) {
      return route.fulfill({ body: text, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' } });
    }
    return respondMedia(route, clipFor(url.href));
  });
  await context.route('https://x.com/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const operation = url.pathname.match(/^\/i\/api\/graphql\/[\w-]+\/(\w+)$/)?.[1];
    if (operation) {
      const body = request.postData() ? JSON.parse(request.postData() ?? 'null') : undefined;
      site.requests.push({ name: operation, method: request.method(), body, url });
      const variables = JSON.parse(url.searchParams.get('variables') ?? '{}');
      const json = (data: unknown) => route.fulfill({ json: data });
      switch (operation) {
        case 'HomeTimeline':
          return json(timeline(home, 'home-next'));
        case 'TVHomeMixer':
          return json(variables.cursor ? timeline([]) : timeline(mixer, 'mixer-next'));
        case 'MediaTabVideoMixer':
          return json(timeline([]));
        case 'ImmersiveMedia':
          // Related videos around the pinned post, like X's immersive viewer.
          return json(
            variables.cursor
              ? timeline([])
              : timeline(
                  [...home, ...mixer].filter(tweet => tweet.id !== variables.pinned_tweet_id),
                  'immersive-next',
                ),
          );
        case 'TweetDetail':
          return json(conversation(variables.focalTweetId, [...home, ...mixer], replies, accounts));
        case 'AboutAccountQuery':
          return json(aboutJSON(accounts[variables.screenName], variables.screenName));
        case 'SearchTimeline':
          return json(variables.cursor ? timeline(search.slice(1)) : timeline(search.slice(0, 1), 'search-next'));
        case 'FavoriteTweet':
          return json({ data: { favorite_tweet: 'Done' } });
        case 'UnfavoriteTweet':
          return json({ data: { unfavorite_tweet: 'Done' } });
        case 'CreateRetweet':
          return json({ data: { create_retweet: { retweet_results: {} } } });
        case 'DeleteRetweet':
          return json({ data: { unretweet: { source_tweet_results: {} } } });
        case 'CreateBookmark':
          return json({ data: { tweet_bookmark_put: 'Done' } });
        case 'DeleteBookmark':
          return json({ data: { tweet_bookmark_delete: 'Done' } });
        default:
          return json({ data: {} });
      }
    }
    if (url.pathname === '/search') {
      return route.fulfill({ contentType: 'text/html', body: page('Search', SEARCH_SCRIPT) });
    }
    const status = url.pathname.match(/^\/(\w+)\/status\/(\d+)/);
    if (status) {
      const tweet = [...home, ...mixer].find(item => item.id === status[2]) ?? home[0] ?? HOME_TWEETS[0];
      const head = options.styled ? STYLED_PAGE : '';
      return route.fulfill({ contentType: 'text/html', body: page('Post', HOME_SCRIPT, article(tweet, options.styled), head) });
    }
    return route.fulfill({
      contentType: 'text/html',
      body: page(
        'Home',
        HOME_SCRIPT,
        `<a data-spa href="/explore">Explore</a>${home.map(tweet => article(tweet, options.styled)).join('')}`,
        options.styled ? STYLED_PAGE : '',
      ),
    });
  });
  return site;
}
