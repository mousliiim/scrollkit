import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { test } from 'vitest';
import { translate } from '../../../packages/i18n/src';
import { CARD_MARK_CASES } from '../../../tests/support/rich-text-cases';
import { EN } from '../src/runtime/messages';

// The real ES5 build of the universal runtime (same options as build-boot.mjs): the test also proves it compiles to ES5.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/boot.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  target: 'es5',
  write: false,
  logLevel: 'silent',
});
const source = outputFiles[0].text;

/** Loose fake DOM/XHR objects: the runtime reads and writes arbitrary properties on them. */
type Fake = Record<string, any>;

function element(): Fake {
  return {
    textContent: '',
    hidden: false,
    paused: true,
    muted: true,
    volume: 1,
    playbackRate: 1,
    readyState: 0,
    currentTime: 0,
    duration: 30,
    childNodes: [],
    style: {},
    listeners: {} as Record<string, ((...args: unknown[]) => void)[]>,
    attributes: {} as Record<string, string>,
    className: '',
    addEventListener(type: string, callback: (...args: unknown[]) => void) {
      this.listeners[type] = [...(this.listeners[type] ?? []), callback];
    },
    emit(type: string) {
      for (const listener of this.listeners[type] ?? []) listener();
    },
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    },
    getAttribute(name: string) {
      return name === 'src' ? this.src || null : (this.attributes[name] ?? null);
    },
    hasAttribute(name: string) {
      return name in this.attributes;
    },
    removeAttribute(name: string) {
      delete this.attributes[name];
      if (name === 'src') this.src = '';
    },
    getElementsByTagName() {
      return [];
    },
    canPlayType(type: string) {
      return /hvc1/.test(type) ? '' : 'probably';
    },
    load() {
      this.loads = (this.loads ?? 0) + 1;
      this.readyState = 0;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
    focus() {},
    get firstChild() {
      return this.childNodes[0] ?? null;
    },
    appendChild(node: Fake) {
      this.childNodes.push(node);
      this.textContent = this.childNodes.map((child: Fake) => child.textContent).join('');
      return node;
    },
    removeChild(node: Fake) {
      this.childNodes = this.childNodes.filter((child: Fake) => child !== node);
      this.textContent = this.childNodes.map((child: Fake) => child.textContent).join('');
      return node;
    },
    set innerHTML(html: string) {
      this.childNodes = Array.from(html.matchAll(/<(?:dt|dd)>/g), () => element());
    },
  };
}

function setup({ eventStream = false, language = 'fr' } = {}) {
  const ids = [
    'screen-code',
    'lobby-status',
    'new-code',
    'lobby',
    'viewer',
    'display-video',
    'wait',
    'caption',
    'subtitle',
    'author',
    'author-name',
    'author-avatar',
    'avatar-letter',
    'text',
    'screen-audio',
    'screen-audio-label',
    'fullscreen',
    'screen-comment',
    'comment-letter',
    'comment-avatar',
    'comment-name',
    'comment-handle',
    'comment-time',
    'comment-text',
    'caption-time',
    'caption-stats',
    'comment-stats',
    'doctor',
    'doctor-list',
    'doctor-toggle',
    'doctor-close',
  ];
  const elements: Record<string, Fake> = Object.fromEntries(ids.map(id => [id, element()]));
  elements.doctor.hidden = true;
  elements['new-code'].hidden = true;
  elements.viewer.clientWidth = 1920;
  elements.viewer.clientHeight = 1080;
  const requests: Fake[] = [];
  const streams: Fake[] = [];
  const timers: { at: number; callback: () => void }[] = [];
  let interval: () => void = () => {};
  let clock = 1000;
  class XMLHttpRequest {
    [property: string]: any;
    constructor() {
      requests.push(this);
    }
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader() {}
    send(body: string | null) {
      this.body = body ? JSON.parse(body) : null;
    }
    getResponseHeader(name: string) {
      return this.responseHeaders?.[name.toLowerCase()] ?? null;
    }
    respond(status: number, body?: unknown, headers?: Record<string, string>) {
      this.status = status;
      this.responseHeaders = headers;
      this.responseText = body === undefined ? '' : JSON.stringify(body);
      this.onload();
    }
  }
  const window: Fake = {
    setInterval(callback: () => void) {
      interval = callback;
      return 1;
    },
    clearInterval() {},
    clearTimeout() {},
    setTimeout: (callback: () => void, delay: number) => timers.push({ at: clock + delay, callback }),
    addEventListener() {},
    performance: { now: () => clock },
    localStorage: { getItem: () => language, setItem() {} },
    screen: { width: 1920, height: 1080 },
    devicePixelRatio: 1,
  };
  if (eventStream) {
    window.EventSource = class {
      [property: string]: any;
      constructor(url: string) {
        this.url = url;
        streams.push(this);
      }
      close() {
        this.closed = true;
      }
    };
  }
  const document = {
    getElementById: (id: string) => elements[id],
    getElementsByTagName: () => [],
    addEventListener() {},
    createElement: () => element(),
    createTextNode: (text: string) => ({ textContent: text }),
    body: element(),
    documentElement: element(),
    title: '',
  };
  vm.runInNewContext(`Object.hasOwn = undefined;\n${source}`, {
    window,
    document,
    XMLHttpRequest,
    navigator: { language: 'fr-FR' },
    setTimeout: (callback: () => void, delay: number) => timers.push({ at: clock + delay, callback }),
  });
  const pending = (method: string, url: string) =>
    requests.filter(item => item.method === method && item.url === url && !item.status);
  return {
    elements,
    requests,
    streams,
    window,
    video: elements['display-video'],
    pending,
    advance(milliseconds: number) {
      clock += milliseconds;
      for (const timer of timers.splice(0)) {
        if (timer.at <= clock) timer.callback();
        else timers.push(timer);
      }
      interval();
    },
  };
}

const source1 = { id: 'high', path: '/api/media/MEDIA_abcdef12/high', label: '720p' };
const source2 = { id: 'low', path: '/api/media/MEDIA_abcdef12/low', label: '360p' };

function connected(seq: number, media: Fake | null = {}, extra: Fake = {}) {
  return {
    phase: 'connected',
    v: 2,
    device: { id: 'screen-device', name: '' },
    audioWanted: false,
    playback: {
      paused: false,
      muted: false,
      rate: 1,
      volume: 0.8,
      age: 100,
      epoch: 1,
      seq,
      audio: 'desktop',
      media: media && {
        id: 'MEDIA_abcdef12',
        key: '123:0',
        time: 4,
        duration: 30,
        loop: true,
        fit: 'contain',
        sources: [source1, source2],
        ...media,
      },
      ...extra,
    },
  };
}

function connect(screen: ReturnType<typeof setup>, snapshot: Fake = connected(1)) {
  const [request] = screen.pending('POST', '/api/screen/request');
  request.respond(200, snapshot);
  const [hello] = screen.pending('POST', '/api/screen/hello');
  return hello;
}

test('the runtime asks for a pairing code and shows it; failures expose a retry', () => {
  const screen = setup();
  const [request] = screen.pending('POST', '/api/screen/request');
  request.respond(200, { phase: 'pending', code: '482731' });
  assert.equal(screen.elements['screen-code'].textContent, '482731');
  assert.equal(screen.elements['new-code'].hidden, true);

  const failing = setup();
  failing.pending('POST', '/api/screen/request')[0].respond(503, { error: 'unavailable' });
  assert.equal(failing.elements['lobby-status'].textContent, 'Impossible de contacter ScrollKit.');
  assert.equal(failing.elements['new-code'].hidden, false);
});

test('once approved, it negotiates capabilities and plays the first planned relay source', () => {
  const screen = setup();
  const hello = connect(
    screen,
    connected(1, {
      author: 'creator',
      name: 'Creator',
      text: 'A test video',
      date: '2026-11-27T10:24:00.000Z',
      screenComment: { id: '456', author: 'alice', name: 'Alice', text: 'A readable reply' },
    }),
  );
  assert.ok(hello, 'the profile is sent once connected');
  const { capabilities } = hello.body;
  assert.equal(capabilities.protocol, 2);
  assert.equal(capabilities.runtime, 'legacy', 'the ES module upgrades it to modern');
  assert.equal(capabilities.media['mp4/avc'], 'supported');
  assert.equal(capabilities.media['mp4/hevc'], 'unsupported');
  assert.deepEqual(capabilities.display, { width: 1920, height: 1080, pixelRatio: 1 });
  assert.equal(screen.elements.lobby.hidden, true);
  assert.equal(screen.elements.viewer.hidden, false);
  assert.equal(screen.video.src, source1.path);
  assert.equal(screen.elements['author-name'].textContent, 'Creator');
  assert.equal(screen.elements['comment-text'].textContent, 'A readable reply');
  assert.equal(screen.elements.wait.textContent, 'La vidéo se charge…');
});

test('the diagnostics panel displays the plan and codec probes without Object.hasOwn', () => {
  const screen = setup({ language: 'en' });
  connect(screen, connected(1, { unsupported: true, reason: 'codec-unsupported' }));
  assert.equal(screen.elements.wait.textContent, 'This screen doesn’t support this video format.');
  screen.elements['doctor-toggle'].emit('click');
  const rows = screen.elements['doctor-list'].childNodes.map((node: Fake) => node.textContent);
  assert.ok(rows.includes('Source selection'));
  assert.ok(rows.includes('codec-unsupported'));
  assert.ok(rows.some((row: string) => row.includes('mp4/avc supported')));
  screen.window.scrollkitScreen.refine({ runtime: 'modern', media: { 'mp4/hevc': 'supported' } });
  assert.equal(screen.pending('POST', '/api/screen/hello').at(-1).body.capabilities.media['mp4/hevc'], 'supported');
});

test('the legacy screen fits portrait and landscape video without object-fit and still supports fill', () => {
  const screen = setup();
  const hello = connect(screen);
  const { video } = screen;
  video.videoWidth = 720;
  video.videoHeight = 1280;
  video.emit('loadedmetadata');
  assert.deepEqual(video.style, { width: '608px', height: '1080px', left: '656px', top: '0px' });
  video.videoWidth = 1280;
  video.videoHeight = 720;
  video.emit('resize');
  assert.deepEqual(video.style, { width: '1920px', height: '1080px', left: '0px', top: '0px' });
  video.videoWidth = 720;
  video.videoHeight = 1280;
  hello.respond(200, connected(2, { fit: 'fill' }));
  assert.deepEqual(video.style, { width: '1920px', height: '3413px', left: '0px', top: '-1166px' });
});

test('only opaque relay media paths are ever loaded', () => {
  const screen = setup();
  connect(
    screen,
    connected(1, {
      sources: [
        { id: 'direct', path: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4' },
        { id: 'escape', path: '/api/media/MEDIA_abcdef12/../../desktop/info' },
      ],
    }),
  );
  assert.equal(screen.video.src ?? '', '');
  assert.equal(screen.elements.wait.textContent, 'Cet écran ne peut pas lire cette vidéo.');
});

test('event stream snapshots are applied in order; late or duplicated ones are ignored', () => {
  const screen = setup({ eventStream: true });
  connect(screen, connected(5, { screenComment: { id: '1', name: 'Alice', text: 'First' } }));
  assert.equal(screen.streams.length, 1);
  assert.equal(screen.streams[0].url, '/api/screen/events');
  const send = (snapshot: Fake) => screen.streams[0].onmessage({ data: JSON.stringify(snapshot) });
  send(connected(7, { screenComment: { id: '2', name: 'Bob', text: 'Newer' } }));
  assert.equal(screen.elements['comment-text'].textContent, 'Newer');
  send(connected(6, { screenComment: { id: '3', name: 'Carol', text: 'Late' } }));
  send(connected(7, { screenComment: { id: '4', name: 'Dan', text: 'Duplicate' } }));
  assert.equal(screen.elements['comment-text'].textContent, 'Newer');
  // A new desktop session (epoch) starts a new sequence.
  send({
    ...connected(1, { screenComment: { id: '5', name: 'Eve', text: 'New session' } }),
    playback: {
      ...connected(1).playback,
      epoch: 2,
      media: { ...connected(1).playback.media, screenComment: { id: '5', name: 'Eve', text: 'New session' } },
    },
  });
  assert.equal(screen.elements['comment-text'].textContent, 'New session');
});

test('B6: after a fallback, a snapshot listing the failed source first again never reloads it', () => {
  const screen = setup();
  connect(screen);
  assert.equal(screen.video.src, source1.path);
  // The decoder fails on the first source; the runtime checks its status (a 200: the format is the problem).
  screen.video.error = { code: 3 };
  screen.video.emit('error');
  screen.pending('HEAD', source1.path)[0].respond(200);
  assert.equal(screen.video.src, source2.path);
  const [report] = screen.pending('POST', '/api/screen/report');
  assert.deepEqual([report.body.event, report.body.source, report.body.error], ['failed', 'high', 'decode']);
  screen.video.error = null;
  // The relay keeps listing `high` first (it did not re-plan yet): the screen stays on the working source.
  screen.pending('GET', '/api/screen/status');
  screen.advance(1100);
  screen.pending('GET', '/api/screen/status')[0].respond(200, connected(2));
  assert.equal(screen.video.src, source2.path);
  const loads = screen.video.loads;
  screen.advance(1100);
  screen.pending('GET', '/api/screen/status')[0].respond(200, connected(3));
  assert.equal(screen.video.loads, loads, 'no reload of any source');
});

test('transient network errors are retried with backoff before falling back; 403 stops playback', () => {
  const screen = setup();
  connect(screen);
  for (let attempt = 0; attempt < 2; attempt++) {
    screen.video.error = { code: 2 };
    screen.video.emit('error');
    screen.pending('HEAD', source1.path)[0].respond(502);
    assert.equal(screen.elements.wait.textContent, 'Optimisation de la lecture…');
    // Backoff with jitter: at most 0.6 s, then 1.2 s.
    screen.advance(1300);
    assert.equal(screen.video.src, source1.path, `retry ${attempt + 1} keeps the same source`);
  }
  screen.video.emit('error');
  screen.pending('HEAD', source1.path)[0].respond(502);
  assert.equal(screen.video.src, source2.path, 'after bounded retries, the next source');

  const revoked = setup();
  connect(revoked);
  revoked.video.error = { code: 4 };
  revoked.video.emit('error');
  revoked.pending('HEAD', source1.path)[0].respond(403);
  assert.equal(revoked.video.src, '');
  assert.equal(revoked.elements.wait.textContent, 'Cet écran n’est plus autorisé. Associe-le à nouveau.');
});

test('an authenticated HEAD retries native playback of the same file before abandoning the source', () => {
  const screen = setup();
  connect(screen);
  const ticket = `1795898880000.screen______.${'a'.repeat(32)}`;
  const headers = { 'x-scrollkit-media-ticket': ticket };
  screen.video.error = { code: 4 };
  screen.video.emit('error');
  screen.pending('HEAD', source1.path)[0].respond(200, undefined, headers);
  assert.equal(screen.video.src, `${source1.path}?play=${ticket}`);
  assert.equal(screen.pending('POST', '/api/screen/report').length, 0);

  screen.video.emit('error');
  screen.pending('HEAD', source1.path)[0].respond(200, undefined, headers);
  assert.equal(screen.video.src, source2.path);
  screen.elements['doctor-toggle'].emit('click');
  const rows = screen.elements['doctor-list'].childNodes.map((node: Fake) => node.textContent);
  assert.ok(rows.includes('720p · ticket · HTML5 4 · HEAD 200'));
  assert.ok(!rows.some((row: string) => row.includes(ticket)));
});

test('once the native player needed a ticket, the next clips start with one instead of failing first', () => {
  const screen = setup();
  connect(screen);
  const ticket = `1795898880000.screen______.${'a'.repeat(32)}`;
  const headers = { 'x-scrollkit-media-ticket': ticket };
  screen.video.error = { code: 4 };
  screen.video.emit('error');
  screen.pending('HEAD', source1.path)[0].respond(200, undefined, headers);
  screen.video.error = null;
  screen.video.readyState = 4;
  screen.video.emit('playing');

  const next = { id: 'next', path: '/api/media/MEDIA_bcdefa23/next', label: '720p' };
  screen.advance(1000);
  const [poll] = screen.pending('GET', '/api/screen/status');
  poll.respond(200, connected(2, { id: 'MEDIA_bcdefa23', sources: [next] }));
  const [head] = screen.pending('HEAD', next.path);
  assert.ok(head, 'a ticket is requested before the native player opens the file');
  head.respond(200, undefined, headers);
  assert.equal(screen.video.src, `${next.path}?play=${ticket}`);
  screen.elements['doctor-toggle'].emit('click');
  const rows = screen.elements['doctor-list'].childNodes.map((node: Fake) => node.textContent);
  assert.ok(rows.includes('ticket (le lecteur natif n’envoie pas le cookie)'));
});

test('a network failure of the last source is retried in rounds, then explained; it is not reported as a bad file', () => {
  const screen = setup();
  connect(screen, connected(1, { sources: [source1] }));
  const fail = () => {
    screen.video.error = { code: 2 };
    screen.video.emit('error');
    screen.pending('HEAD', source1.path)[0].respond(503);
  };
  let seq = 2;
  // Time passes with the relay still answering (no snapshot for 9 s would mean "disconnected").
  const wait = (milliseconds: number) => {
    for (let elapsed = 0; elapsed < milliseconds; elapsed += 500) {
      screen.advance(500);
      for (const poll of screen.pending('GET', '/api/screen/status')) poll.respond(200, connected(seq++, { sources: [source1] }));
    }
  };
  for (let round = 0; round <= 3; round++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      fail();
      wait(1500);
    }
    if (round < 3) wait(16000);
  }
  const failed = screen.requests.filter(item => item.url === '/api/screen/report' && item.body?.event === 'failed');
  assert.equal(failed.length, 0, 'the relay keeps planning this source');
  assert.equal(
    screen.elements.wait.textContent,
    'La vidéo n’arrive pas jusqu’à cet écran. Vérifie le Wi-Fi de la TV et de l’ordinateur. Nouvel essai…',
  );
  assert.equal(screen.video.src, '', 'nothing is loaded while waiting for the next round');
});

test('the cards follow the phone’s size and transparency; the post card fades after a few seconds', () => {
  const screen = setup();
  connect(screen, connected(1, { name: 'Creator', text: 'A post', commentSize: 120, commentTransparency: 50 }));
  assert.equal(screen.elements['screen-comment'].style.transform, 'scale(1.2)');
  assert.equal(screen.elements['screen-comment'].style.backgroundColor, 'rgba(16, 16, 16, 0.5)');
  assert.equal(screen.elements.caption.style.backgroundColor, 'rgba(16, 16, 16, 0.5)');
  assert.ok(!screen.elements.caption.className.includes('is-faded'));
  screen.advance(7100);
  assert.ok(screen.elements.caption.className.includes('is-faded'), 'the post card fades');
  // The next video shows its post card again.
  for (const poll of screen.pending('GET', '/api/screen/status'))
    poll.respond(200, connected(2, { id: 'MEDIA_bcdefa23', key: '456:0', name: 'Other', text: 'Next post' }));
  assert.ok(!screen.elements.caption.className.includes('is-faded'));
});

test('mentions and hashtags of the cards are bold text, never markup from the post', () => {
  const screen = setup();
  connect(screen, connected(1, { name: 'Creator', text: '@ridge_line <b>hi</b> mail@example.com #dawn' }));
  const text = screen.elements.text;
  assert.equal(text.textContent, '@ridge_line <b>hi</b> mail@example.com #dawn');
  const marks = text.childNodes.filter((node: Fake) => node.className === 'mention').map((node: Fake) => node.textContent);
  assert.deepEqual(marks, ['@ridge_line', '#dawn']);
});

test('the cards mark the same mentions and hashtags as the player (French, Unicode, links first)', () => {
  for (const { text, marks } of CARD_MARK_CASES) {
    const screen = setup();
    connect(screen, connected(1, { name: 'Creator', text }));
    const node = screen.elements.text;
    assert.equal(node.textContent, text);
    const found = node.childNodes.filter((child: Fake) => child.className === 'mention').map((child: Fake) => child.textContent);
    assert.deepEqual(found, marks, text);
  }
});

test('sound follows the relay route: here when this screen owns it, muted when another screen does', () => {
  const screen = setup({ eventStream: true });
  connect(screen, { ...connected(1), audioWanted: true, playback: { ...connected(1).playback, audio: 'here' } });
  screen.video.readyState = 4;
  screen.advance(250);
  assert.equal(screen.video.muted, false);
  screen.streams[0].onmessage({
    data: JSON.stringify({ ...connected(2), audioWanted: false, playback: { ...connected(2).playback, audio: 'other' } }),
  });
  screen.advance(250);
  assert.equal(screen.video.muted, true);
});

test('the runtime speaks English when chosen, with the catalog translations', () => {
  const screen = setup({ language: 'en' });
  screen.pending('POST', '/api/screen/request')[0].respond(503, {});
  assert.equal(screen.elements['lobby-status'].textContent, 'Couldn’t reach ScrollKit.');
  for (const [french, english] of Object.entries(EN)) {
    assert.equal(translate(french, undefined, 'en'), english, `catalog entry for “${french}”`);
  }
});

test('the relay clock offset keeps the least delayed sample (NTP-style)', async () => {
  const { relayOffset, resetClock, sampleClock } = await import('../src/runtime/http');
  resetClock();
  assert.equal(relayOffset(), null);
  // Relay clock = local + 5000. A fast exchange (10 ms) and a slow, asymmetric one (400 ms).
  sampleClock(5000 + 105, 100, 110);
  sampleClock(5000 + 250, 200, 600);
  assert.equal(relayOffset(), 5000);
  sampleClock('bad', 0, 1);
  assert.equal(relayOffset(), 5000);
  resetClock();
  assert.equal(relayOffset(), null);
});

test('a revoked or expired screen asks for a fresh code by itself (a TV has no keyboard)', () => {
  const screen = setup();
  connect(screen);
  screen.pending('GET', '/api/screen/status');
  screen.advance(1100);
  screen.pending('GET', '/api/screen/status')[0].respond(200, { phase: 'expired' });
  assert.equal(screen.elements.lobby.hidden, false);
  const [request] = screen.pending('POST', '/api/screen/request');
  assert.ok(request, 'a new code is requested');
  request.respond(200, { phase: 'pending', code: '135790' });
  assert.equal(screen.elements['screen-code'].textContent, '135790');
});
