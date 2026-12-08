/**
 * Replies of the current clip: the side panel, the fullscreen on-screen comment cards and the
 * paginated list read by the phone remote. Threads are cached for the last 48 posts.
 */
import { COMMENT_SETTINGS, type CommentSetting, type PostStats } from '@scrollkit/protocol';
import { readFlag, readSetting, type SettingName, saveSetting } from '@scrollkit/storage';

const PHONE_PAGE = 24;
const MAX_THREADS = 48;

/** Public profile of an account as the platform shows it next to a post or a reply. */
export interface AccountIdentity {
  handle: string;
  name: string;
  avatar: string;
  bio: string;
  followers?: number | undefined;
  following?: number | undefined;
  /** Account creation date ('' or absent when unknown). */
  joined?: string | undefined;
  /** Free-text location written on the profile. */
  location?: string | undefined;
  verified?: boolean | undefined;
  /** Kind of check mark when it is not the usual one: X shows organizations in gold, governments in grey. */
  verifiedType?: 'business' | 'government' | undefined;
  /** Profile banner image. */
  banner?: string | undefined;
}

export interface ConversationReply extends AccountIdentity {
  id: string;
  nested: boolean;
  text: string;
  /** Language of `text` as the platform detected it (BCP 47, lowercase). */
  lang?: string | undefined;
  date: string;
  likeCount?: number | undefined;
  repostCount?: number | undefined;
  bookmarkCount?: number | undefined;
  /** The reply's own state on X for the signed-in account (liked, reposted, bookmarked) and its counts. */
  stats?: PostStats | undefined;
}

export interface ReplyPage {
  replies: ConversationReply[];
  cursor?: string | undefined;
}

/** Loads replies of a post. Resolves `page: null` when the payload is not a conversation. */
export interface ReplySource {
  load(
    id: string,
    cursor: string | undefined,
    known: ReadonlyMap<string, unknown>,
  ): Promise<{ page: ReplyPage | null; stats?: PostStats | undefined; author?: AccountIdentity | undefined }>;
}

/** What the conversation needs from the player view. */
export interface ConversationView {
  replies: {
    autoScroll(enabled: boolean, running: boolean): void;
    replyStatus(status: string, next?: string, pending?: boolean, hasNext?: boolean): void;
    clearReplies(): void;
    appendReplies(replies: ConversationReply[]): void;
    step(direction: number): void;
  };
  toggleReplies(open: boolean, focus: boolean): void;
  fullscreenComments(enabled: boolean): void;
  fullscreenCommentStyle(size: number, transparency: number): void;
  fullscreenCommentPaused(paused: boolean): void;
  fullscreenComment(reply?: ConversationReply): void;
  message(text: string): void;
}

export interface PhoneComments {
  id: string;
  phase: 'loading' | 'error' | 'ready' | 'empty';
  more: boolean;
  items: (ConversationReply & { author: string })[];
}

export interface Conversation {
  isOpen(): boolean;
  isAuto(): boolean;
  step(direction: number): void;
  setOpen(visible: boolean, focus?: boolean): void;
  more(): Promise<void>;
  syncScroll(): void;
  setFullscreen(value: boolean): void;
  /** An external screen shows the player: on-screen comments rotate for it even when this window is not fullscreen. */
  setScreen(value: boolean): void;
  fullscreenComments(): boolean;
  fullscreenReply(): ConversationReply | undefined;
  fullscreenCommentSize(): number;
  fullscreenCommentTransparency(): number;
  fullscreenCommentSpeed(): number;
  fullscreenCommentsPaused(): boolean;
  setFullscreenCommentSize(value: number): void;
  setFullscreenCommentTransparency(value: number): void;
  setFullscreenCommentSpeed(value: number): void;
  toggleFullscreenCommentsPause(): void;
  toggleFullscreenComments(): void;
  setPhoneOpen(value: boolean): void;
  phoneComments(): PhoneComments | null;
  phoneMore(): Promise<void>;
  setClip(id: string | undefined): void;
  toggleAuto(): void;
  /** Forgets the conversation. `openReplies`: the replies open with the next video (the player opens). */
  reset(openReplies?: boolean): void;
}

interface Thread {
  items: Map<string, ConversationReply>;
  cursors: Set<string>;
  cursor?: string | undefined;
  loading?: boolean;
  loaded?: boolean;
  failed?: boolean;
}

const COMMENT_STORAGE: Record<CommentSetting, SettingName> = {
  'comment-size': 'fullscreen-comment-size',
  'comment-transparency': 'fullscreen-comment-transparency',
  'comment-speed': 'fullscreen-comment-speed',
};

/** Saved card setting snapped to its 5-step grid; the default when the saved value is not an integer. */
function savedCommentSetting(name: CommentSetting): number {
  const [minimum, maximum, fallback] = COMMENT_SETTINGS[name];
  const value = Number(readSetting(COMMENT_STORAGE[name], String(fallback)));
  return Number.isInteger(value)
    ? minimum + Math.round((Math.max(minimum, Math.min(maximum, value)) - minimum) / 5) * 5
    : fallback;
}

function validCommentSetting(name: CommentSetting, value: number): boolean {
  const [minimum, maximum] = COMMENT_SETTINGS[name];
  return Number.isInteger(value) && (value - minimum) % 5 === 0 && value >= minimum && value <= maximum;
}

export interface ConversationOptions {
  replies: ReplySource;
  view: ConversationView;
  onPostStats: (id: string, stats: PostStats) => void;
  currentVideo: () => HTMLVideoElement | undefined;
  align: () => void;
}

export function createConversation({ replies, view, onPostStats, currentVideo, align }: ConversationOptions): Conversation {
  let threads = new Map<string, Thread>();
  let open = false;
  let clipId: string | undefined;
  let currentId: string | undefined;
  let phoneOpen = false;
  let phoneOffset = 0;
  let automatic = readFlag('auto-replies');
  let overlayEnabled = readFlag('fullscreen-comments');
  let overlaySize = savedCommentSetting('comment-size');
  let overlayTransparency = savedCommentSetting('comment-transparency');
  let overlaySpeed = savedCommentSetting('comment-speed');
  let fullscreen = false;
  let screen = false;
  let overlayPaused = false;
  let overlayTimer: ReturnType<typeof setTimeout> | undefined;
  let overlayDeadline = 0;
  let overlayRemaining = 0;
  let overlayTask: (() => void) | undefined;
  let overlaySpeedSensitive = false;
  let repliesShownBeforePage = 0;
  let fullscreenReply: ConversationReply | undefined;
  /** Post whose reply is on screen: a reply never outlives the video it belongs to. */
  let replyClip: string | undefined;
  const shownComments = new Set<string>();
  /** Replies open with the first video every time the player opens; closing them lasts until it closes. */
  let openOnFirstClip = true;
  view.fullscreenComments(overlayEnabled);
  view.fullscreenCommentStyle(overlaySize, overlayTransparency);
  view.fullscreenCommentPaused(overlayPaused);

  const showingOverlay = () => (fullscreen || screen) && overlayEnabled && Boolean(clipId);
  /** The desktop draws the card only in fullscreen; an external screen gets it through `fullscreenReply()`. */
  const display = (reply?: ConversationReply) => view.fullscreenComment(fullscreen ? reply : undefined);

  function scheduleOverlay(task: () => void, duration: number, speedSensitive = false): void {
    clearTimeout(overlayTimer);
    overlayTimer = undefined;
    overlayTask = task;
    overlaySpeedSensitive = speedSensitive;
    overlayRemaining = Math.max(0, duration);
    overlayDeadline = performance.now() + overlayRemaining;
    if (overlayPaused) return;
    overlayTimer = setTimeout(() => {
      overlayTimer = undefined;
      const next = overlayTask;
      overlayTask = undefined;
      overlayRemaining = 0;
      overlayDeadline = 0;
      overlaySpeedSensitive = false;
      next?.();
    }, overlayRemaining);
  }

  function clearOverlay(): void {
    clearTimeout(overlayTimer);
    overlayTimer = undefined;
    overlayTask = undefined;
    overlayRemaining = overlayDeadline = 0;
    overlaySpeedSensitive = false;
    fullscreenReply = undefined;
    replyClip = undefined;
    overlayPaused = false;
    repliesShownBeforePage = 0;
    shownComments.clear();
    view.fullscreenComment();
    view.fullscreenCommentPaused(overlayPaused);
  }

  function threadFor(id: string): Thread {
    let thread = threads.get(id);
    if (!thread) {
      if (threads.size >= MAX_THREADS) {
        const oldest = threads.keys().next();
        if (!oldest.done) threads.delete(oldest.value);
      }
      thread = { items: new Map(), cursors: new Set() };
      threads.set(id, thread);
    }
    return thread;
  }

  function showNextComment(): void {
    if (!showingOverlay() || overlayPaused || overlayTask || !clipId) return;
    const thread = threadFor(clipId);
    for (const reply of thread.items.values()) {
      if (!reply.text.trim() || shownComments.has(reply.id)) continue;
      shownComments.add(reply.id);
      fullscreenReply = reply;
      replyClip = clipId;
      display(reply);
      // Longer comments stay longer; the speed setting scales every duration.
      const duration = (Math.min(18000, 6500 + reply.text.length * 25) * 100) / overlaySpeed;
      scheduleOverlay(
        () => {
          fullscreenReply = undefined;
          replyClip = undefined;
          display();
          scheduleOverlay(showNextComment, 320);
        },
        duration,
        true,
      );
      return;
    }
    if (thread.loading || thread.failed) return;
    if (!thread.loaded || (thread.cursor && shownComments.size > repliesShownBeforePage)) {
      repliesShownBeforePage = shownComments.size;
      void more();
    }
  }

  function syncScroll(): void {
    const video = currentVideo();
    const running = Boolean(open && automatic && video && !video.paused && !video.seeking && video.readyState >= 3);
    view.replies.autoScroll(automatic, running);
  }

  function renderStatus(thread: Thread): void {
    if (thread.loading) view.replies.replyStatus('Loading replies…');
    else if (thread.failed) view.replies.replyStatus('Couldn’t load replies from X.', 'Try again');
    else if (!thread.items.size && !thread.cursor) view.replies.replyStatus('No replies to show.');
    else view.replies.replyStatus('', thread.cursor ? 'Load more replies' : '', false, Boolean(thread.cursor));
  }

  async function more(): Promise<void> {
    const id = clipId;
    if ((!open && !phoneOpen && !showingOverlay()) || !id) return;
    const thread = threadFor(id);
    if (thread.loading || (thread.loaded && !thread.cursor)) return;
    const cursor = thread.cursor;
    thread.loading = true;
    if (open) renderStatus(thread);
    let result: Awaited<ReturnType<ReplySource['load']>>;
    try {
      result = await replies.load(id, cursor, thread.items);
    } catch {
      thread.loading = false;
      thread.failed = true;
      if (open && currentId === id && threads.get(id) === thread) renderStatus(thread);
      else if (clipId === id && showingOverlay()) view.message('Couldn’t load replies from X.');
      return;
    }
    const { page, stats } = result;
    if (stats) onPostStats(id, stats);
    const fresh: ConversationReply[] = [];
    thread.loading = false;
    thread.failed = !page;
    if (page) {
      thread.loaded = true;
      if (cursor) thread.cursors.add(cursor);
      thread.cursor = page.cursor && thread.cursors.has(page.cursor) ? undefined : page.cursor;
      for (const reply of page.replies) {
        if (thread.items.has(reply.id)) continue;
        thread.items.set(reply.id, reply);
        fresh.push(reply);
      }
      // X can answer every "more" with a new cursor and nothing new: that is the end of the thread, otherwise
      // the button (and auto-scroll) would load the same empty page forever.
      if (cursor && !fresh.length) thread.cursor = undefined;
    }
    if (open && currentId === id && threads.get(id) === thread) {
      view.replies.appendReplies(fresh);
      renderStatus(thread);
    }
    if (clipId === id && threads.get(id) === thread) showNextComment();
  }

  function loadPhoneThread(): void {
    if (phoneOpen && clipId && !threadFor(clipId).loaded) void more();
  }

  function render(): void {
    if (!open || !clipId) return;
    currentId = clipId;
    const thread = threadFor(clipId);
    view.replies.clearReplies();
    view.replies.appendReplies([...thread.items.values()]);
    if (thread.loaded || thread.loading || thread.failed) renderStatus(thread);
    else void more();
  }

  function setOpen(visible: boolean, focus = true): void {
    if (visible && !clipId) return;
    open = visible;
    view.toggleReplies(open, focus);
    align();
    if (open) render();
    syncScroll();
  }

  function setCommentSetting(name: CommentSetting, value: number): boolean {
    if (!validCommentSetting(name, value)) return false;
    saveSetting(COMMENT_STORAGE[name], String(value));
    return true;
  }

  return {
    isOpen: () => open,
    isAuto: () => automatic,
    step(direction) {
      if (!clipId) return;
      if (!open) setOpen(true, false);
      view.replies.step(direction);
    },
    setOpen,
    more,
    syncScroll,
    setFullscreen(value) {
      if (fullscreen === value) return;
      fullscreen = value;
      clearOverlay();
      showNextComment();
    },
    setScreen(value) {
      if (screen === value) return;
      screen = value;
      if (fullscreen) return;
      clearOverlay();
      showNextComment();
    },
    fullscreenComments: () => overlayEnabled,
    fullscreenReply: () => (showingOverlay() && replyClip === clipId ? fullscreenReply : undefined),
    fullscreenCommentSize: () => overlaySize,
    fullscreenCommentTransparency: () => overlayTransparency,
    fullscreenCommentSpeed: () => overlaySpeed,
    fullscreenCommentsPaused: () => overlayPaused,
    setFullscreenCommentSize(value) {
      if (!setCommentSetting('comment-size', value)) return;
      overlaySize = value;
      view.fullscreenCommentStyle(overlaySize, overlayTransparency);
    },
    setFullscreenCommentTransparency(value) {
      if (!setCommentSetting('comment-transparency', value)) return;
      overlayTransparency = value;
      view.fullscreenCommentStyle(overlaySize, overlayTransparency);
    },
    setFullscreenCommentSpeed(value) {
      if (!setCommentSetting('comment-speed', value)) return;
      const previousSpeed = overlaySpeed;
      overlaySpeed = value;
      if (overlayTask && overlaySpeedSensitive) {
        // Rescale the remaining display time of the current card to the new speed.
        const remaining = overlayTimer === undefined ? overlayRemaining : Math.max(0, overlayDeadline - performance.now());
        scheduleOverlay(overlayTask, (remaining * previousSpeed) / overlaySpeed, true);
      }
    },
    toggleFullscreenCommentsPause() {
      if (!showingOverlay()) return;
      overlayPaused = !overlayPaused;
      if (overlayPaused) {
        if (overlayTimer !== undefined) {
          overlayRemaining = Math.max(0, overlayDeadline - performance.now());
          clearTimeout(overlayTimer);
          overlayTimer = undefined;
        }
      } else if (overlayTask) scheduleOverlay(overlayTask, overlayRemaining, overlaySpeedSensitive);
      else showNextComment();
      view.fullscreenCommentPaused(overlayPaused);
    },
    toggleFullscreenComments() {
      overlayEnabled = !overlayEnabled;
      saveSetting('fullscreen-comments', overlayEnabled);
      view.fullscreenComments(overlayEnabled);
      clearOverlay();
      if (showingOverlay() && clipId && threadFor(clipId).failed) void more();
      else showNextComment();
    },
    setPhoneOpen(value) {
      phoneOpen = value;
      phoneOffset = 0;
      loadPhoneThread();
    },
    phoneComments() {
      if (!phoneOpen || !clipId) return null;
      const thread = threadFor(clipId);
      return {
        id: clipId,
        phase: thread.loading ? 'loading' : thread.failed ? 'error' : thread.items.size ? 'ready' : 'empty',
        more: thread.items.size > phoneOffset + PHONE_PAGE || Boolean(thread.cursor),
        items: [...thread.items.values()]
          .slice(phoneOffset, phoneOffset + PHONE_PAGE)
          .map(reply => ({ ...reply, author: reply.handle })),
      };
    },
    async phoneMore() {
      if (!phoneOpen || !clipId) return;
      const id = clipId;
      const thread = threadFor(id);
      const next = phoneOffset + PHONE_PAGE;
      if (thread.items.size <= next) await more();
      if (phoneOpen && clipId === id && thread.items.size > next) phoneOffset = next;
    },
    setClip(id) {
      if (clipId !== id || (replyClip !== undefined && replyClip !== id)) {
        phoneOffset = 0;
        clearOverlay();
      }
      clipId = id;
      if (id && openOnFirstClip) {
        openOnFirstClip = false;
        setOpen(true, false);
      } else if (id && open && id !== currentId) render();
      else if (!id && open) setOpen(false, false);
      loadPhoneThread();
      showNextComment();
      syncScroll();
    },
    toggleAuto() {
      automatic = !automatic;
      saveSetting('auto-replies', automatic);
      if (automatic && !open && clipId) setOpen(true, false);
      syncScroll();
    },
    reset(openReplies = true) {
      setOpen(false, false);
      threads = new Map();
      clipId = currentId = undefined;
      phoneOffset = 0;
      clearOverlay();
      openOnFirstClip = openReplies;
      view.replies.clearReplies();
    },
  };
}
