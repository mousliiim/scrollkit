/**
 * Relay load and endurance benchmark (no browser). Bundles the relay of a checkout with esbuild, runs it in a child
 * process next to a simulated CDN, and drives it over HTTP like the desktop extension, a phone and N screens
 * (video elements reading byte ranges at playback speed, seeking and switching videos). Measures the child's CPU
 * time and resident memory from /proc (Linux), media time to first byte, upstream traffic and errors.
 *
 *   node tests/bench/relay-load.mjs [--root <checkout>] [--protocol old|new] [--screens 1,4,8] [--switches 24]
 *
 * Writes test-results/relay-load-<protocol>.json.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(option('root', path.join(here, '../..')));
const protocol = option('protocol', 'new');
const screenCounts = option('screens', protocol === 'old' ? '1' : '1,4,8')
  .split(',')
  .map(Number);
const SWITCHES = Number(option('switches', '24'));
const ENDURANCE = Number(option('endurance', '300'));
const CODE = '424242';
const CLIPS = 8;
const CLIP_BYTES = 4 * 1024 * 1024;

// ---------------------------------------------------------------- child process: relay + simulated CDN
const workdir = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-relay-load-'));
const entry = path.join(workdir, 'entry.ts');
writeFileSync(
  entry,
  `
import { createRemoteServer } from ${JSON.stringify(path.join(root, 'apps/relay/src/server.ts'))};
const SIZE = ${CLIP_BYTES};
const clips = new Map();
const clip = id => { let data = clips.get(id); if (!data) { data = Buffer.alloc(SIZE, Number(id) % 251); clips.set(id, data); } return data; };
const stats = { requests: 0, bytes: 0 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fetchMedia(url, init) {
  stats.requests++;
  const id = url.match(/ext_tw_video\\/(\\d+)\\//)?.[1] ?? '0';
  const body = clip(id);
  const match = new Headers(init.headers).get('range')?.match(/^bytes=(\\d+)-(\\d*)$/);
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  if (start >= body.length) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + body.length } });
  await sleep(30);
  const slice = body.subarray(start, end + 1);
  let offset = 0;
  const signal = init.signal;
  const stream = new ReadableStream({
    async pull(controller) {
      if (signal?.aborted) { controller.error(new Error('aborted')); return; }
      const chunk = slice.subarray(offset, offset + 65536);
      offset += chunk.length; stats.bytes += chunk.length;
      await sleep(chunk.length / 6250); // 50 Mbit/s per response
      controller.enqueue(new Uint8Array(chunk));
      if (offset >= slice.length) controller.close();
    },
    cancel() {},
  });
  const headers = { 'content-type': 'video/mp4', 'content-length': String(slice.length), 'accept-ranges': 'bytes', etag: '"' + id + '"' };
  if (match) headers['content-range'] = 'bytes ' + start + '-' + end + '/' + body.length;
  return new Response(init.method === 'HEAD' ? null : stream, { status: match ? 206 : 200, headers });
}
const relay = createRemoteServer({ fixedCode: '${CODE}', fetchMedia, assets: new Map() });
relay.server.listen(0, '127.0.0.1', () => process.send?.({ port: relay.server.address().port }));
process.on('message', message => { if (message === 'stats') process.send?.({ stats }); });
`,
);
const bundle = path.join(workdir, 'relay.mjs');
await build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  absWorkingDir: root,
  nodePaths: [path.join(root, 'node_modules'), path.join(root, 'apps/relay/node_modules')],
  logLevel: 'error',
});

function startChild() {
  const child = spawn(process.execPath, [bundle], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  return new Promise(resolve => child.once('message', message => resolve({ child, port: message.port })));
}

function childStats(child) {
  return new Promise(resolve => {
    child.once('message', message => resolve(message.stats));
    child.send('stats');
  });
}

const TICKS = 100; // USER_HZ on Linux
function processUsage(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const cpu = (Number(fields[11]) + Number(fields[12])) / TICKS;
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const rss = Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) / 1024;
  return { cpu, rss };
}

// ---------------------------------------------------------------- HTTP helpers
let port = 0;
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

function request(pathname, { method = 'GET', headers = {}, body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method,
        agent,
        headers: {
          host: `127.0.0.1:${port}`,
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...(cookie && { cookie }),
          ...headers,
        },
      },
      response => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          data += chunk;
        });
        response.on('end', () => {
          let json;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: response.statusCode, headers: response.headers, json });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const cookieOf = response => String(response.headers['set-cookie'] ?? '').split(';')[0];

const percentile = (values, p) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] * 10) / 10;
};
const summary = values => ({
  n: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  max: percentile(values, 100),
});

// ---------------------------------------------------------------- desktop simulation
const DESKTOP = { 'x-scrollkit-desktop': '1' };
let desktopHeaders = { ...DESKTOP };
let currentClip = 0;
let clipStarted = performance.now();
let polling = true;

const videoURL = index => `https://video.twimg.com/ext_tw_video/${1000 + index}/pu/vid/720x1280/clip.mp4?tag=12`;

/** What the X adapter describes for a clip (new protocol). */
function descriptor(index, url) {
  return {
    key: `${1000 + index}:0`,
    platformId: 'x',
    kind: 'video',
    variants: [
      {
        id: 'v0',
        url,
        delivery: 'progressive',
        container: 'mp4',
        videoCodec: 'avc',
        audioCodec: 'aac',
        codecSource: 'inferred',
        width: 720,
        height: 1280,
        bitrate: 2000000,
      },
    ],
    restrictions: { external: 'allowed', cache: 'session' },
  };
}

function desktopState() {
  const time = (performance.now() - clipStarted) / 1000;
  const url = videoURL(currentClip);
  const next = videoURL((currentClip + 1) % CLIPS);
  return {
    ready: true,
    playable: true,
    paused: false,
    muted: true,
    volume: 1,
    rate: 1,
    rateTarget: 1,
    media: {
      url,
      fallbacks: [],
      key: `${1000 + currentClip}:0`,
      jump: 0,
      time,
      duration: 30,
      loop: true,
      text: 'bench',
      author: 'bench',
      name: 'Bench',
      ...(protocol === 'new' && {
        descriptor: descriptor(currentClip, url),
        upcoming: [{ role: 'next', descriptor: descriptor((currentClip + 1) % CLIPS, next) }],
      }),
    },
  };
}

async function desktopLoop() {
  while (polling) {
    try {
      await request('/api/desktop/poll', { method: 'POST', headers: desktopHeaders, body: { state: desktopState() } });
    } catch {
      await delay(100);
    }
  }
}

// ---------------------------------------------------------------- screen simulation
async function pairScreen(phoneCookie) {
  const requested = await request('/api/screen/request', { method: 'POST', body: {} });
  const cookie = cookieOf(requested);
  const code = requested.json?.code;
  const approved = await request('/api/screen/approve', { method: 'POST', body: { code }, cookie: phoneCookie });
  if (approved.status !== 200) throw new Error(`screen approval failed: ${approved.status}`);
  if (protocol === 'new') {
    // A modern screen announces what it decodes and its display.
    await request('/api/screen/hello', {
      method: 'POST',
      cookie,
      body: {
        capabilities: {
          protocol: 2,
          runtime: 'modern',
          media: { 'mp4/avc': 'supported', 'mp4/avc-baseline': 'supported', mp4: 'supported' },
          display: { width: 1920, height: 1080, pixelRatio: 1 },
        },
      },
    });
  }
  return cookie;
}

async function mediaPath(cookie) {
  const status = await request('/api/screen/status', { cookie });
  return status.json?.playback?.media?.url ?? '';
}

/**
 * Reads a byte range like a video element: the first 1 MiB as fast as possible, then at `kbps`, until `duration`
 * ms elapsed or the body ends. Returns the time to first byte and the bytes read.
 */
function readMedia(pathname, cookie, { range = 'bytes=0-', duration = 1500, kbps = 3000 } = {}) {
  return new Promise(resolve => {
    const started = performance.now();
    let firstByte = Number.NaN;
    let bytes = 0;
    let status = 0;
    const outgoing = http.request(
      { host: '127.0.0.1', port, path: pathname, agent, headers: { host: `127.0.0.1:${port}`, cookie, range } },
      response => {
        status = response.statusCode ?? 0;
        response.on('data', chunk => {
          if (Number.isNaN(firstByte)) firstByte = performance.now() - started;
          bytes += chunk.length;
          if (bytes > 1048576) {
            const elapsed = performance.now() - started;
            const allowed = 1048576 + (elapsed / 1000) * ((kbps * 1000) / 8);
            if (bytes > allowed) {
              response.pause();
              setTimeout(() => response.resume(), Math.min(200, ((bytes - allowed) / ((kbps * 1000) / 8)) * 1000));
            }
          }
        });
        response.on('end', () => finish());
        response.on('error', () => finish());
      },
    );
    const timer = setTimeout(() => {
      outgoing.destroy();
      finish();
    }, duration);
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ firstByte, bytes, status });
    }
    outgoing.on('error', () => finish());
    outgoing.end();
  });
}

async function screenLoop(cookie, measures, stopAt) {
  let lastPath = '';
  while (performance.now() < stopAt) {
    const pathname = await mediaPath(cookie);
    if (!pathname || pathname === lastPath) {
      await delay(50);
      continue;
    }
    lastPath = pathname;
    const first = await readMedia(pathname, cookie, { duration: 1500 });
    measures.ttfb.push(first.firstByte);
    measures.bytes += first.bytes;
    if (first.status !== 206 && first.status !== 200) measures.errors++;
    // A seek to the middle of the clip.
    const seek = await readMedia(pathname, cookie, { range: `bytes=${CLIP_BYTES / 2}-`, duration: 400 });
    measures.seekTtfb.push(seek.firstByte);
    measures.bytes += seek.bytes;
    if (seek.status !== 206) measures.errors++;
  }
}

// ---------------------------------------------------------------- scenarios
async function scenario(screens, switches) {
  const { child, port: childPort } = await startChild();
  port = childPort;
  try {
    polling = true;
    currentClip = 0;
    clipStarted = performance.now();
    if (protocol === 'new') {
      const claim = await request('/api/desktop/claim', { method: 'POST', headers: DESKTOP, body: {} });
      desktopHeaders = { ...DESKTOP, 'x-scrollkit-desktop-key': claim.json?.key ?? '' };
    }
    const desktop = desktopLoop();
    const paired = await request('/api/pair', { method: 'POST', body: { code: CODE } });
    const phoneCookie = cookieOf(paired);
    const cookies = [];
    for (let index = 0; index < screens; index++) cookies.push(await pairScreen(phoneCookie));
    await delay(300);
    const before = processUsage(child.pid);
    let peakRss = before.rss;
    const sampler = setInterval(() => {
      peakRss = Math.max(peakRss, processUsage(child.pid).rss);
    }, 100);
    const measures = { ttfb: [], seekTtfb: [], bytes: 0, errors: 0 };
    const started = performance.now();
    const switchEvery = 2200;
    const stopAt = started + switches * switchEvery;
    const loops = cookies.map(cookie => screenLoop(cookie, measures, stopAt));
    while (performance.now() < stopAt) {
      await delay(switchEvery);
      currentClip = (currentClip + 1) % CLIPS;
      clipStarted = performance.now();
    }
    await Promise.all(loops);
    clearInterval(sampler);
    const after = processUsage(child.pid);
    const seconds = (performance.now() - started) / 1000;
    const upstream = await childStats(child);
    polling = false;
    await desktop.catch(() => {});
    return {
      screens,
      switches,
      seconds: Math.round(seconds * 10) / 10,
      relayCpuPercent: Math.round(((after.cpu - before.cpu) / seconds) * 1000) / 10,
      relayRssMB: { start: Math.round(before.rss), peak: Math.round(peakRss), end: Math.round(after.rss) },
      mediaTtfbMs: summary(measures.ttfb),
      seekTtfbMs: summary(measures.seekTtfb),
      deliveredMB: Math.round((measures.bytes / 1048576) * 10) / 10,
      upstreamRequests: upstream.requests,
      upstreamMB: Math.round((upstream.bytes / 1048576) * 10) / 10,
      errors: measures.errors,
    };
  } finally {
    polling = false;
    child.kill();
  }
}

async function endurance(switches) {
  const { child, port: childPort } = await startChild();
  port = childPort;
  try {
    polling = true;
    if (protocol === 'new') {
      const claim = await request('/api/desktop/claim', { method: 'POST', headers: DESKTOP, body: {} });
      desktopHeaders = { ...DESKTOP, 'x-scrollkit-desktop-key': claim.json?.key ?? '' };
    }
    const desktop = desktopLoop();
    const phone = cookieOf(await request('/api/pair', { method: 'POST', body: { code: CODE } }));
    const cookie = await pairScreen(phone);
    const rss = [];
    let errors = 0;
    for (let index = 0; index < switches; index++) {
      currentClip = index % CLIPS;
      clipStarted = performance.now();
      // Let the desktop report the new clip (long poll answers within 620 ms with a screen).
      let pathname = '';
      for (let attempt = 0; attempt < 80 && !pathname; attempt++) {
        const status = await request('/api/screen/status', { cookie });
        const media = status.json?.playback?.media;
        if (media?.key === `${1000 + currentClip}:0`) pathname = media.url;
        else await delay(25);
      }
      const read = await readMedia(pathname, cookie, { duration: 120, range: 'bytes=0-262143' });
      if (read.status !== 206) errors++;
      if (index % 25 === 0) rss.push(Math.round(processUsage(child.pid).rss));
    }
    rss.push(Math.round(processUsage(child.pid).rss));
    polling = false;
    await desktop.catch(() => {});
    return { switches, errors, rssMB: rss };
  } finally {
    polling = false;
    child.kill();
  }
}

const results = { protocol, root, date: new Date().toISOString(), node: process.version, cpus: os.cpus().length, scenarios: [] };
for (const screens of screenCounts) {
  const result = await scenario(screens, SWITCHES);
  results.scenarios.push(result);
  console.log(JSON.stringify(result));
}
results.endurance = await endurance(ENDURANCE);
console.log(JSON.stringify(results.endurance));
agent.destroy();
mkdirSync(path.join(here, '../../test-results'), { recursive: true });
writeFileSync(path.join(here, `../../test-results/relay-load-${protocol}.json`), `${JSON.stringify(results, null, 2)}\n`);
await once(process, 'beforeExit');
