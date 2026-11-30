import assert from 'node:assert/strict';
import { createReplySource, type XClient } from '@scrollkit/adapter-x';
import { type ConversationReply, type ConversationView, createConversation } from '@scrollkit/core';
import { onTestFinished, test } from 'vitest';
import { fake, settle } from '../support/fake';

/** Wires the conversation to X replies the way the content script does. */
const xReplies = (client: Pick<XClient, 'detail'>) => ({ replies: createReplySource(client), onPostStats() {} });

test('updates and saves fullscreen comment appearance and speed settings', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  values.set('scrollkit:fullscreen-comments', 'true');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
    },
  });
  onTestFinished(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });

  const styles = [];
  const view = {
    fullscreenComments() {},
    fullscreenCommentStyle(size, transparency) {
      styles.push([size, transparency]);
    },
    fullscreenComment() {},
    fullscreenCommentPaused(paused) {
      pausedStates.push(paused);
    },
    // Replies open with the first video: a panel that renders nothing.
    toggleReplies() {},
    replies: fake<ConversationView['replies']>({ autoScroll() {}, clearReplies() {}, appendReplies() {}, replyStatus() {} }),
  };
  const pausedStates = [];
  const conversation = createConversation({
    ...xReplies({ detail: () => new Promise(() => {}) }),
    view: fake<ConversationView>(view),
    currentVideo: () => null,
    align() {},
  });

  assert.deepEqual(styles.at(-1), [100, 30]);
  conversation.setFullscreenCommentSize(120);
  assert.deepEqual(styles.at(-1), [120, 30]);
  conversation.setFullscreenCommentTransparency(45);
  assert.deepEqual(styles.at(-1), [120, 45]);
  conversation.setFullscreenCommentSize(50);
  assert.deepEqual(styles.at(-1), [50, 45]);
  conversation.setFullscreenCommentTransparency(0);
  assert.deepEqual(styles.at(-1), [50, 0]);
  conversation.setFullscreenCommentSpeed(125);
  assert.equal(conversation.fullscreenCommentSpeed(), 125);
  conversation.setFullscreenCommentSpeed(123);
  assert.equal(conversation.fullscreenCommentSpeed(), 125);
  conversation.setFullscreen(true);
  conversation.setClip('123');
  conversation.toggleFullscreenCommentsPause();
  assert.equal(conversation.fullscreenCommentsPaused(), true);
  conversation.toggleFullscreenCommentsPause();
  assert.equal(conversation.fullscreenCommentsPaused(), false);
  assert.deepEqual(pausedStates.slice(-2), [true, false]);
  assert.equal(values.get('scrollkit:fullscreen-comment-size'), '50');
  assert.equal(values.get('scrollkit:fullscreen-comment-transparency'), '0');
  assert.equal(values.get('scrollkit:fullscreen-comment-speed'), '125');
});

test('pausing fullscreen comments preserves the current comment and its remaining time', async () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const values = new Map([['scrollkit:fullscreen-comments', 'true']]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) },
  });
  let now = 0,
    nextTimer = 0;
  const timers = new Map();
  globalThis.setTimeout = ((callback, delay = 0) => {
    const id = ++nextTimer;
    timers.set(id, { callback, at: now + Math.max(0, Number(delay) || 0) });
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = id => timers.delete(id);
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  onTestFinished(() => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
    if (performanceDescriptor) Object.defineProperty(globalThis, 'performance', performanceDescriptor);
    else delete globalThis.performance;
  });

  const reply = {
    rest_id: '456',
    legacy: { id_str: '456', in_reply_to_status_id_str: '123', conversation_id_str: '123', full_text: 'Readable comment' },
  };
  const detail = {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            entries: [{ content: { itemContent: { tweet_results: { result: reply } } } }],
          },
        ],
      },
    },
  };
  let visibleComment: ConversationReply | undefined;
  const view = {
    fullscreenComments() {},
    fullscreenCommentStyle() {},
    fullscreenComment(comment) {
      visibleComment = comment;
    },
    fullscreenCommentPaused() {},
    // Replies open with the first video: a panel that renders nothing.
    toggleReplies() {},
    replies: fake<ConversationView['replies']>({ autoScroll() {}, clearReplies() {}, appendReplies() {}, replyStatus() {} }),
  };
  const conversation = createConversation({
    ...xReplies({ detail: async () => detail }),
    view: fake<ConversationView>(view),
    currentVideo: () => null,
    align() {},
  });
  conversation.setFullscreen(true);
  conversation.setClip('123');
  // The X reply source adds asynchronous steps; let the reply request settle before asserting.
  await settle();
  assert.equal(visibleComment?.text, 'Readable comment');
  assert.equal(conversation.fullscreenReply()?.text, 'Readable comment');
  const duration = (Math.min(18000, 6500 + visibleComment.text.length * 25) * 100) / 75;

  function advance(milliseconds) {
    const target = now + milliseconds;
    while (true) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      now = timer.at;
      timer.callback();
    }
    now = target;
  }

  advance(2000);
  conversation.toggleFullscreenCommentsPause();
  advance(15000);
  assert.equal(visibleComment?.text, 'Readable comment');
  assert.equal(conversation.fullscreenReply()?.text, 'Readable comment');
  conversation.toggleFullscreenCommentsPause();
  advance(duration - 2001);
  assert.equal(visibleComment?.text, 'Readable comment');
  advance(2);
  assert.equal(visibleComment, undefined);
  assert.equal(conversation.fullscreenReply(), undefined);
});

test('with an external screen connected, comments rotate for the screen without drawing on the desktop window', async () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map([['scrollkit:fullscreen-comments', 'true']]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) },
  });
  onTestFinished(() => {
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
  });
  const reply = {
    rest_id: '456',
    legacy: { id_str: '456', in_reply_to_status_id_str: '123', conversation_id_str: '123', full_text: 'For the TV' },
  };
  const detail = {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: reply } } } }] }],
      },
    },
  };
  const drawn: (ConversationReply | undefined)[] = [];
  const conversation = createConversation({
    ...xReplies({ detail: async () => detail }),
    view: fake<ConversationView>({
      fullscreenComments() {},
      fullscreenCommentStyle() {},
      fullscreenComment(comment) {
        drawn.push(comment);
      },
      fullscreenCommentPaused() {},
      // Replies open with the first video: a panel that renders nothing.
      toggleReplies() {},
      replies: fake<ConversationView['replies']>({ autoScroll() {}, clearReplies() {}, appendReplies() {}, replyStatus() {} }),
    }),
    currentVideo: () => null,
    align() {},
  });
  conversation.setClip('123');
  await settle();
  assert.equal(conversation.fullscreenReply(), undefined, 'nothing without fullscreen or a screen');
  conversation.setScreen(true);
  await settle();
  assert.equal(conversation.fullscreenReply()?.text, 'For the TV');
  assert.ok(
    drawn.every(comment => comment === undefined),
    'the desktop window shows no card outside fullscreen',
  );
  conversation.setScreen(false);
  assert.equal(conversation.fullscreenReply(), undefined);
});

test('a failed reply request clears loading state and exposes a retry', async () => {
  let requests = 0;
  const statuses = [];
  const view = {
    fullscreenComments() {},
    fullscreenCommentStyle() {},
    fullscreenComment() {},
    fullscreenCommentPaused() {},
    toggleReplies() {},
    replies: fake<ConversationView['replies']>({
      autoScroll() {},
      clearReplies() {},
      appendReplies() {},
      replyStatus(...status) {
        statuses.push(status);
      },
    }),
    message() {},
  };
  const conversation = createConversation({
    ...xReplies({
      async detail() {
        requests++;
        throw new Error('Offline');
      },
    }),
    view: fake<ConversationView>(view),
    currentVideo: () => null,
    align() {},
  });
  conversation.setClip('123');
  conversation.setOpen(true, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.ok(statuses.some(([message]) => message === 'Couldn’t load replies from X.'));

  await conversation.more();
  assert.equal(requests, 2);
  assert.ok(statuses.some(([message]) => message === 'Couldn’t load replies from X.'));
});

test('a thread ends when X answers "more" with a new cursor but no new reply (no endless loading)', async () => {
  const reply = (id: string): ConversationReply =>
    fake<ConversationReply>({ id, handle: 'someone', name: 'Someone', text: `Reply ${id}`, nested: false });
  let requests = 0;
  const statuses: unknown[][] = [];
  const conversation = createConversation({
    replies: {
      async load(_id, cursor) {
        requests++;
        // Every answer carries a fresh cursor; only the first page has replies.
        return { page: { replies: cursor ? [reply('2')] : [reply('1'), reply('2')], cursor: `cursor-${requests}` } };
      },
    },
    onPostStats() {},
    view: fake<ConversationView>({
      fullscreenComments() {},
      fullscreenCommentStyle() {},
      fullscreenComment() {},
      fullscreenCommentPaused() {},
      toggleReplies() {},
      replies: fake<ConversationView['replies']>({
        autoScroll() {},
        clearReplies() {},
        appendReplies() {},
        replyStatus(...status) {
          statuses.push(status);
        },
      }),
      message() {},
    }),
    currentVideo: () => null,
    align() {},
  });
  conversation.setClip('123');
  conversation.setOpen(true, false);
  await settle();
  assert.equal(requests, 1);
  assert.equal(statuses.at(-1)?.[3], true, 'the first page offers more');
  await conversation.more();
  assert.equal(requests, 2);
  assert.equal(statuses.at(-1)?.[3], false, 'an empty page ends the thread');
  await conversation.more();
  assert.equal(requests, 2, 'no further request');
});

test('a comment on screen never outlives its video: moving to another post shows that post’s replies only', async () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map([['scrollkit:fullscreen-comments', 'true']]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) },
  });
  onTestFinished(() => {
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
  });
  const reply = (post: string): ConversationReply =>
    fake<ConversationReply>({ id: `${post}9`, handle: 'fan', name: 'Fan', text: `About ${post}`, nested: false });
  let release: () => void = () => {};
  const drawn: (string | undefined)[] = [];
  const conversation = createConversation({
    replies: {
      async load(id) {
        // The second post answers slowly: the first post's card must already be gone meanwhile.
        if (id === '222') await new Promise<void>(resolve => (release = resolve));
        return { page: { replies: [reply(id)], cursor: undefined } };
      },
    },
    onPostStats() {},
    view: fake<ConversationView>({
      fullscreenComments() {},
      fullscreenCommentStyle() {},
      fullscreenComment(comment) {
        drawn.push(comment?.text);
      },
      fullscreenCommentPaused() {},
      // Replies open with the first video: a panel that renders nothing.
      toggleReplies() {},
      replies: fake<ConversationView['replies']>({ autoScroll() {}, clearReplies() {}, appendReplies() {}, replyStatus() {} }),
    }),
    currentVideo: () => null,
    align() {},
  });
  conversation.setFullscreen(true);
  conversation.setClip('111');
  await settle();
  assert.equal(conversation.fullscreenReply()?.text, 'About 111');
  conversation.setClip('222');
  assert.equal(drawn.at(-1), undefined, 'the previous post’s card leaves at once');
  assert.equal(conversation.fullscreenReply(), undefined);
  release();
  await settle();
  assert.equal(conversation.fullscreenReply()?.text, 'About 222');
  assert.equal(drawn.at(-1), 'About 222');
});
