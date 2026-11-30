/**
 * Display details of the media shown on the external screen. Plain functions without Zod: the screen app runs on TV and console
 * browsers and stays as small as possible.
 */
import {
  boundedText,
  commentSetting,
  counter,
  handle,
  isFiniteNumber,
  isPostId,
  record,
  screenAvatar,
  type UnknownRecord,
} from './values';

export interface ScreenComment {
  id: string;
  author: string;
  name: string;
  avatar: string;
  text: string;
  date: string;
  likeCount: number | undefined;
  repostCount: number | undefined;
  bookmarkCount: number | undefined;
}

/** Display details of the media on the external screen (everything but its sources). */
export interface ScreenMediaDetails {
  /** Platform-scoped media key (`<publication>:<index>`). */
  key: string;
  jump: number;
  time: number;
  duration: number;
  stalled: boolean;
  loop: boolean;
  fit: 'contain' | 'fill';
  text: string;
  subtitle: string;
  author: string;
  name: string;
  avatar: string;
  /** Post date (ISO or X format, ≤ 80 characters) and public counts, shown on the caption card. */
  date: string;
  likeCount: number | undefined;
  repostCount: number | undefined;
  bookmarkCount: number | undefined;
  screenComment: ScreenComment | null;
  /** Card settings chosen on the phone (same grid as the desktop player): comment size in %, transparency in %. */
  commentSize: number;
  commentTransparency: number;
}

export function screenComment(value: unknown): ScreenComment | null {
  const input = record(value);
  if (!input || !isPostId(input.id) || typeof input.text !== 'string') return null;
  return {
    id: input.id,
    // `handle` from the player, `author` once the relay has sanitized it (the screen validates again).
    author: handle(input.handle ?? input.author),
    name: boundedText(input.name, 80),
    avatar: screenAvatar(input.avatar),
    text: input.text.slice(0, 1200),
    date: typeof input.date === 'string' && input.date.length <= 80 ? input.date : '',
    likeCount: counter(input.likeCount),
    repostCount: counter(input.repostCount),
    bookmarkCount: counter(input.bookmarkCount),
  };
}

/** Sanitizes every field of a screen media block except its URLs. */
export function screenMediaDetails(input: UnknownRecord): ScreenMediaDetails {
  return {
    key: typeof input.key === 'string' && /^[\w.:-]{1,128}$/.test(input.key) ? input.key : '',
    jump: typeof input.jump === 'number' && Number.isSafeInteger(input.jump) && input.jump >= 0 ? input.jump : 0,
    time: isFiniteNumber(input.time) ? Math.max(0, input.time) : 0,
    duration: isFiniteNumber(input.duration) ? Math.max(0, input.duration) : 0,
    stalled: input.stalled === true,
    loop: input.loop !== false,
    fit: input.fit === 'fill' ? 'fill' : 'contain',
    text: boundedText(input.text, 320),
    subtitle: boundedText(input.subtitle, 400),
    author: handle(input.author),
    name: boundedText(input.name, 80),
    avatar: screenAvatar(input.avatar),
    date: typeof input.date === 'string' && input.date.length <= 80 ? input.date : '',
    likeCount: counter(input.likeCount),
    repostCount: counter(input.repostCount),
    bookmarkCount: counter(input.bookmarkCount),
    screenComment: screenComment(input.screenComment),
    commentSize: commentSetting('comment-size', input.commentSize),
    commentTransparency: commentSetting('comment-transparency', input.commentTransparency),
  };
}
