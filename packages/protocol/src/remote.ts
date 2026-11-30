import { PLATFORM_ID, type PlatformCapability, parseCapabilities } from '@scrollkit/platform-sdk';
import * as z from 'zod/mini';
import { COMMENT_SETTINGS, type CommentSetting, MAX_RATE, MIN_RATE, POST_ACTIONS, type PostAction } from './constants';
import { type DesktopMediaState, desktopMedia } from './engine';
import {
  boundedText,
  clamp,
  commentSetting,
  counter,
  handle,
  isCommentSetting,
  isFiniteNumber,
  isPostId,
  isRequestId,
  record,
  remoteThumbnail,
  remoteTopic,
  screenAvatar,
  type UnknownRecord,
} from './values';

/** Commands without arguments, sent as plain strings (wire format kept for existing phones). */
export const PLAYBACK_COMMANDS = [
  'previous',
  'next',
  'toggle-play',
  'toggle-mute',
  'rewind',
  'forward',
  'slower',
  'faster',
  'reset-speed',
  'replies',
  'replies-auto',
  'replies-up',
  'replies-down',
  'fullscreen',
  'fullscreen-comments',
  'fullscreen-comments-pause',
  'fit',
  'fill',
  'auto-next',
  'captions',
  'phone-replies-more',
] as const;
export type PlaybackCommand = (typeof PLAYBACK_COMMANDS)[number];

const requestId = z.string().check(z.regex(/^[a-f0-9]{16}$/));
const HISTORY_KEY = /^[\w.:-]{1,128}$/;
/** Videos of the session history sent to phones, most recent first. */
export const REMOTE_HISTORY_LIMIT = 20;
const roundedHundredth = (value: number) => Math.round(value * 100) / 100;
const commentValue = (name: CommentSetting) => {
  const [minimum, maximum] = COMMENT_SETTINGS[name];
  return z.int().check(
    z.minimum(minimum),
    z.maximum(maximum),
    z.refine(value => (value - minimum) % 5 === 0),
  );
};

const playbackCommand = z.enum(PLAYBACK_COMMANDS);
const volumeCommand = z.object({
  command: z.literal('volume'),
  volume: z.pipe(z.number().check(z.minimum(0), z.maximum(1)), z.transform(roundedHundredth)),
});
const phoneRepliesCommand = z.object({ command: z.literal('phone-replies'), open: z.boolean() });
const commentSizeCommand = z.object({ command: z.literal('comment-size'), value: commentValue('comment-size') });
const commentTransparencyCommand = z.object({
  command: z.literal('comment-transparency'),
  value: commentValue('comment-transparency'),
});
const commentSpeedCommand = z.object({ command: z.literal('comment-speed'), value: commentValue('comment-speed') });
const speedCommand = z.object({
  command: z.literal('speed'),
  rate: z.pipe(z.number().check(z.minimum(MIN_RATE), z.maximum(MAX_RATE)), z.transform(roundedHundredth)),
});
const speedPreviewCommand = z.object({
  command: z.literal('speed-preview'),
  rate: z.union([z.literal(0.5), z.literal(2), z.null()]),
});
const postActionCommand = z.object({
  command: z.literal('post-action'),
  id: requestId,
  kind: z.enum(POST_ACTIONS),
  postId: z.string().check(z.regex(/^\d{1,25}$/)),
  enabled: z.boolean(),
});
const shuffleCommand = z.object({ command: z.literal('shuffle'), id: requestId });
/** Plays a video of the session history again (its platform-scoped media key). */
const historyPlayCommand = z.object({ command: z.literal('history-play'), key: z.string().check(z.regex(HISTORY_KEY)) });
const searchCommand = z.object({
  command: z.literal('search'),
  id: requestId,
  topic: z.pipe(
    z.pipe(
      z.string(),
      z.transform((value: string) => remoteTopic(value)),
    ),
    z.string().check(z.minLength(1)),
  ),
});

const parameterCommand = z.discriminatedUnion('command', [
  volumeCommand,
  phoneRepliesCommand,
  commentSizeCommand,
  commentTransparencyCommand,
  commentSpeedCommand,
  speedCommand,
  speedPreviewCommand,
  postActionCommand,
  shuffleCommand,
  searchCommand,
  historyPlayCommand,
]);

/** Every command the phone can send to the player, after validation and normalization. */
export const remoteCommandSchema = z.union([playbackCommand, parameterCommand]);
export type RemoteCommand = z.infer<typeof remoteCommandSchema>;
export type ParameterCommand = z.infer<typeof parameterCommand>;
export type DiscoveryCommand = z.infer<typeof shuffleCommand> | z.infer<typeof searchCommand>;
export type PostActionCommand = z.infer<typeof postActionCommand>;

/** Validates and normalizes a remote command. Returns null when it is not acceptable. */
export function remoteCommand(value: unknown): RemoteCommand | null {
  const parsed = remoteCommandSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const isDiscoveryCommand = (command: RemoteCommand | null | undefined): command is DiscoveryCommand =>
  typeof command === 'object' && command !== null && (command.command === 'search' || command.command === 'shuffle');

/** Commands whose latest value replaces any queued value of the same kind. */
export const COALESCED_COMMANDS = new Set<string>([
  'speed',
  'speed-preview',
  'volume',
  'phone-replies',
  'comment-size',
  'comment-transparency',
  'comment-speed',
]);

export const DISCOVERY_PHASES = ['loading', 'ready', 'empty', 'error'] as const;
export type DiscoveryPhase = (typeof DISCOVERY_PHASES)[number];
export type DiscoveryStatus = DiscoveryCommand & { phase: DiscoveryPhase };

export const POST_ERRORS = ['changed', 'busy', 'session', 'failed'] as const;
export type PostError = (typeof POST_ERRORS)[number];

export interface RemotePost {
  id: string;
  author: string;
  /** Display name of the author ('' when unknown). */
  name: string;
  /** Post text for the phone's now-playing card ('' when none). */
  text: string;
  /** Video thumbnail and author picture on the X image CDN ('' when unknown). */
  poster: string;
  avatar: string;
  /** Post date (≤ 80 characters, '' when unknown). */
  date: string;
  likeCount: number | undefined;
  repostCount: number | undefined;
  bookmarkCount: number | undefined;
  replyCount: number | undefined;
  like: boolean;
  bookmark: boolean;
  repost: boolean;
  pending: PostAction[];
}

/** A video watched in this session, as the phone's history lists it. */
export interface RemoteHistoryItem {
  key: string;
  author: string;
  name: string;
  text: string;
  poster: string;
  /** When it was watched (ms since the epoch). */
  at: number;
  current: boolean;
  /** Still in the desktop feed (otherwise listed but not playable). */
  available: boolean;
  like: boolean;
  repost: boolean;
  bookmark: boolean;
}

export interface PostResult {
  id: string;
  postId: string;
  kind: PostAction;
  ok: boolean;
  error: PostError | '';
}

export interface RemoteComment {
  id: string;
  author: string;
  name: string;
  nested: boolean;
  text: string;
}

export interface RemoteComments {
  id: string;
  phase: DiscoveryPhase;
  more: boolean;
  items: RemoteComment[];
}

/** Player state reported by the desktop and relayed to phones (and, for media, to the external screen). */
export interface RemoteStatus {
  ready: boolean;
  playable: boolean;
  paused: boolean;
  muted: boolean;
  rate: number;
  rateTarget: number;
  replies: boolean;
  autoReplies: boolean;
  autoNext: boolean;
  fullscreen: boolean;
  fullscreenComments: boolean;
  fullscreenCommentSize: number;
  fullscreenCommentTransparency: number;
  fullscreenCommentSpeed: number;
  fullscreenCommentsPaused: boolean;
  fullscreenFailed: boolean;
  fit: 'contain' | 'fill';
  captions: boolean;
  captionsAvailable: boolean;
  comments: RemoteComments | null;
  discovery: DiscoveryStatus | null;
  post: RemotePost | null;
  postResults: PostResult[];
  history: RemoteHistoryItem[];
  volume: number;
  media: DesktopMediaState | null;
  /** Platform of the desktop player and what it supports; phones hide the rest. */
  platform: RemotePlatform | null;
}

export interface RemotePlatform {
  id: string;
  name: string;
  capabilities: PlatformCapability[];
}

function remotePlatform(value: unknown): RemotePlatform | null {
  const input = record(value);
  if (!input || typeof input.id !== 'string' || !PLATFORM_ID.test(input.id)) return null;
  return { id: input.id, name: boundedText(input.name, 40), capabilities: parseCapabilities(input.capabilities) };
}

const isPhase = (value: unknown): value is DiscoveryPhase =>
  typeof value === 'string' && (DISCOVERY_PHASES as readonly string[]).includes(value);
const isPostAction = (value: unknown): value is PostAction =>
  typeof value === 'string' && (POST_ACTIONS as readonly string[]).includes(value);
const isPostError = (value: unknown): value is PostError =>
  typeof value === 'string' && (POST_ERRORS as readonly string[]).includes(value);
const clampRate = (value: unknown, fallback: number) => (isFiniteNumber(value) ? clamp(value, MIN_RATE, MAX_RATE) : fallback);

function remoteComments(value: unknown): RemoteComments | null {
  const input = record(value);
  if (!input || !isPostId(input.id) || !isPhase(input.phase)) return null;
  return {
    id: input.id,
    phase: input.phase,
    more: input.more === true,
    items: Array.isArray(input.items)
      ? input.items.slice(0, 32).flatMap(item => {
          const reply = record(item);
          if (!reply || !isPostId(reply.id) || typeof reply.text !== 'string') return [];
          return [
            {
              id: reply.id,
              author: handle(reply.author),
              name: boundedText(reply.name, 70),
              nested: reply.nested === true,
              text: reply.text.slice(0, 440),
            },
          ];
        })
      : [],
  };
}

function remotePost(value: unknown): RemotePost | null {
  const input = record(value);
  if (!input || !isPostId(input.id)) return null;
  const pending = Array.isArray(input.pending) ? input.pending : [];
  return {
    id: input.id,
    author: handle(input.author),
    name: boundedText(input.name, 80),
    text: boundedText(input.text, 1000),
    poster: remoteThumbnail(input.poster),
    avatar: screenAvatar(input.avatar),
    date: typeof input.date === 'string' && input.date.length <= 80 ? input.date : '',
    likeCount: counter(input.likeCount),
    repostCount: counter(input.repostCount),
    bookmarkCount: counter(input.bookmarkCount),
    replyCount: counter(input.replyCount),
    like: input.like === true,
    bookmark: input.bookmark === true,
    repost: input.repost === true,
    pending: POST_ACTIONS.filter(kind => pending.includes(kind)),
  };
}

function remoteHistory(value: unknown): RemoteHistoryItem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, REMOTE_HISTORY_LIMIT).flatMap(item => {
    const entry = record(item);
    if (!entry || typeof entry.key !== 'string' || !HISTORY_KEY.test(entry.key)) return [];
    return [
      {
        key: entry.key,
        author: handle(entry.author),
        name: boundedText(entry.name, 80),
        text: boundedText(entry.text, 160),
        poster: remoteThumbnail(entry.poster),
        at: isFiniteNumber(entry.at) && entry.at > 0 ? Math.round(entry.at) : 0,
        current: entry.current === true,
        available: entry.available !== false,
        like: entry.like === true,
        repost: entry.repost === true,
        bookmark: entry.bookmark === true,
      },
    ];
  });
}

function postResults(value: unknown): PostResult[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-8).flatMap(item => {
    const entry = record(item);
    if (!entry || !isRequestId(entry.id) || !isPostId(entry.postId) || !isPostAction(entry.kind)) return [];
    const error = isPostError(entry.error) ? entry.error : '';
    return entry.ok === true || error ? [{ id: entry.id, postId: entry.postId, kind: entry.kind, ok: !error, error }] : [];
  });
}

function discoveryStatus(value: unknown): DiscoveryStatus | null {
  const command = remoteCommand(value);
  const phase = record(value)?.phase;
  return isDiscoveryCommand(command) && isPhase(phase) ? { ...command, phase } : null;
}

/** Sanitizes a player status received from the desktop. Every field falls back to a safe default. */
export function remoteStatus(value?: unknown): RemoteStatus {
  const input: UnknownRecord = record(value) ?? {};
  const ready = input.ready === true;
  const rate = clampRate(input.rate, 1);
  return {
    ready,
    playable: ready && input.playable !== false,
    paused: input.paused !== false,
    muted: input.muted === true,
    rate,
    rateTarget: clampRate(input.rateTarget, rate),
    replies: input.replies === true,
    autoReplies: input.autoReplies === true,
    autoNext: input.autoNext === true,
    fullscreen: input.fullscreen === true,
    fullscreenComments: input.fullscreenComments === true,
    fullscreenCommentSize: commentSetting('comment-size', input.fullscreenCommentSize),
    fullscreenCommentTransparency: commentSetting('comment-transparency', input.fullscreenCommentTransparency),
    fullscreenCommentSpeed: commentSetting('comment-speed', input.fullscreenCommentSpeed),
    fullscreenCommentsPaused: input.fullscreenCommentsPaused === true,
    fullscreenFailed: input.fullscreenFailed === true,
    fit: input.fit === 'fill' ? 'fill' : 'contain',
    captions: input.captions === true,
    captionsAvailable: input.captionsAvailable === true,
    comments: ready ? remoteComments(input.comments) : null,
    discovery: discoveryStatus(input.discovery),
    post: ready ? remotePost(input.post) : null,
    postResults: postResults(input.postResults),
    history: ready ? remoteHistory(input.history) : [],
    volume: isFiniteNumber(input.volume) ? clamp(input.volume, 0, 1) : 1,
    media: ready ? desktopMedia(input.media) : null,
    platform: ready ? remotePlatform(input.platform) : null,
  };
}

export { isCommentSetting };
