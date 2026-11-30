/**
 * Simulated TV media pipeline driving the real ES5 playback controller (runtime/player.ts).
 *
 * The fake video behaves like the native players of older smart TVs filmed during testing (LG webOS):
 * - a seek, or loading a source, empties the decoder for `seekCostMs` before frames come back;
 * - changing `playbackRate` can flush the pipeline for `rateGlitchMs` (0 = harmless);
 * - network hiccups are scheduled at fixed times.
 * The desktop clock runs on its own and sends a snapshot every second, like the relay.
 *
 * These are simulations: they reproduce the mechanism seen on the TV, not the TV itself.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { test } from 'vitest';

const { outputFiles } = await build({
  stdin: {
    contents: `import { createPlayer } from './src/runtime/player'; window.createPlayer = createPlayer;`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  target: 'es5',
  write: false,
  logLevel: 'silent',
});
const source = outputFiles[0].text;

type Listener = () => void;

interface Scenario {
  /** Where the sound plays: `desktop` keeps the TV aligned with the computer, `here` lets it play on its own. */
  audio?: string;
  seekCostMs?: number;
  rateGlitchMs?: number;
  /** Network hiccups: [start ms, length ms]. */
  hiccups?: [number, number][];
  durationMs?: number;
  clipSeconds?: number;
  loop?: boolean;
  noRateControl?: boolean;
  /** Called every simulation step with the time and helpers, to script desktop actions. */
  script?: (time: number, desktop: Desktop, sim: Simulation) => void;
}

interface Desktop {
  id: string;
  time: number;
  duration: number;
  paused: boolean;
  rate: number;
  jump: number;
  loop: boolean;
}

interface Simulation {
  video: Record<string, any>;
  loads: string[];
  /** Position of the previous clip when each load started. */
  loadedAt: number[];
  rateChanges: number;
  seeks: number;
  frozenMs: number;
  /** Longest uninterrupted run of frozen video while the desktop played. */
  longestFreezeMs: number;
  maxDriftMs: number;
  endedAt: number;
}

function simulate(scenario: Scenario) {
  const seekCost = scenario.seekCostMs ?? 900;
  const rateGlitch = scenario.rateGlitchMs ?? 0;
  const clip = scenario.clipSeconds ?? 30;
  let clock = 1000;
  const listeners: Record<string, Listener[]> = {};
  const emit = (type: string) => {
    for (const listener of listeners[type] ?? []) listener();
  };
  const sim: Simulation = {
    video: {},
    loads: [],
    loadedAt: [],
    rateChanges: 0,
    seeks: 0,
    frozenMs: 0,
    longestFreezeMs: 0,
    maxDriftMs: 0,
    endedAt: 0,
  };
  let time = 0;
  let rate = 1;
  let busyUntil = 0;
  let src = '';
  let freeze = 0;
  let wasPlaying = false;
  const video: Record<string, any> = {
    paused: true,
    muted: true,
    volume: 1,
    loop: true,
    readyState: 0,
    seeking: false,
    error: null,
    videoWidth: 1280,
    videoHeight: 720,
    attributes: {} as Record<string, string>,
    addEventListener(type: string, callback: Listener) {
      listeners[type] = [...(listeners[type] ?? []), callback];
    },
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    },
    getAttribute(name: string) {
      return name === 'src' ? src || null : (this.attributes[name] ?? null);
    },
    removeAttribute(name: string) {
      if (name === 'src') src = '';
    },
    load() {
      sim.loadedAt.push(time);
      this.readyState = 0;
      time = 0;
      busyUntil = clock + seekCost;
      sim.loads.push(src);
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
  };
  Object.defineProperty(video, 'src', {
    get: () => src,
    set: (value: string) => {
      src = value;
    },
  });
  Object.defineProperty(video, 'duration', { get: () => (video.readyState ? clip : Number.NaN) });
  Object.defineProperty(video, 'currentTime', {
    get: () => time,
    set: (value: number) => {
      time = Math.max(0, Math.min(clip, value));
      sim.seeks++;
      video.seeking = true;
      video.readyState = 1;
      busyUntil = Math.max(busyUntil, clock + seekCost);
    },
  });
  Object.defineProperty(video, 'playbackRate', {
    get: () => rate,
    set: (value: number) => {
      if (value === rate) return;
      rate = value;
      sim.rateChanges++;
      if (rateGlitch && video.readyState >= 3) {
        video.readyState = 2;
        busyUntil = Math.max(busyUntil, clock + rateGlitch);
      }
    },
  });
  sim.video = video;

  const window: Record<string, any> = { performance: { now: () => clock } };
  vm.runInNewContext(source, { window, XMLHttpRequest: class {}, setTimeout: () => 0 });
  const reports: { event: string; error: string }[] = [];
  const player = window.createPlayer(
    video,
    { report: (event: { event: string; error: string }) => reports.push(event), changed() {} },
    { noRateControl: () => Boolean(scenario.noRateControl) },
  );

  const desktop: Desktop = {
    id: 'MEDIA_aaaaaaaa',
    time: 4,
    duration: clip,
    paused: false,
    rate: 1,
    jump: 0,
    loop: scenario.loop ?? true,
  };
  const snapshot = () => ({
    sentAt: 0,
    paused: desktop.paused,
    muted: false,
    rate: desktop.rate,
    volume: 1,
    age: 0,
    audio: scenario.audio ?? 'desktop',
    media: {
      id: desktop.id,
      key: `${desktop.id}:0`,
      jump: desktop.jump,
      time: desktop.time,
      duration: desktop.duration,
      stalled: false,
      loop: desktop.loop,
      fit: 'contain',
      sources: [{ id: 'high', path: `/api/media/${desktop.id}/high`, label: '720p', format: 'mp4/avc' }],
    },
    unavailable: false,
    unsupported: false,
  });

  const step = 50;
  const total = scenario.durationMs ?? 30000;
  player.update(snapshot(), clock);
  for (let elapsed = 0; elapsed < total; elapsed += step) {
    clock += step;
    scenario.script?.(elapsed, desktop, sim);
    if (!desktop.paused) {
      desktop.time += (step / 1000) * desktop.rate;
      if (desktop.time >= desktop.duration) desktop.time = desktop.loop ? desktop.time - desktop.duration : desktop.duration;
    }
    for (const [start, length] of scenario.hiccups ?? []) {
      if (elapsed === start && video.readyState >= 3) {
        video.readyState = 2;
        busyUntil = Math.max(busyUntil, clock + length);
      }
    }
    if (busyUntil && clock >= busyUntil) {
      busyUntil = 0;
      const wasSeeking = video.seeking;
      video.seeking = false;
      if (video.readyState === 0) emit('loadedmetadata');
      video.readyState = 4;
      if (wasSeeking) emit('seeked');
      emit('canplay');
    }
    const advancing = !video.paused && video.readyState >= 3;
    if (advancing) {
      if (!wasPlaying) emit('playing');
      time += (step / 1000) * rate;
      if (time >= clip) {
        if (video.loop) time -= clip;
        else {
          time = clip;
          video.paused = true;
          sim.endedAt = elapsed;
          emit('ended');
        }
      }
    }
    wasPlaying = advancing;
    // Frozen picture while the person expects motion (after the first frame).
    if (!desktop.paused && !advancing && sim.loads.length && elapsed > 1500) {
      freeze += step;
      sim.frozenMs += step;
      sim.longestFreezeMs = Math.max(sim.longestFreezeMs, freeze);
    } else freeze = 0;
    if (elapsed % 250 === 0) player.tick();
    if (elapsed % 1000 === 0) {
      player.update(snapshot(), clock);
      const metrics = player.metrics();
      if (metrics.driftMs !== null && elapsed > 3000) sim.maxDriftMs = Math.max(sim.maxDriftMs, metrics.driftMs);
    }
  }
  return { sim, metrics: player.metrics(), reports, desktop, player, time: () => time };
}

const summary = (result: ReturnType<typeof simulate>) => ({
  stalls: result.metrics.stalls,
  seekStalls: result.metrics.seekStalls,
  hardSeeks: result.metrics.hardSeeks,
  rateChanges: result.sim.rateChanges,
  frozenMs: result.sim.frozenMs,
  longestFreezeMs: result.sim.longestFreezeMs,
});

// A TV whose seeks cost 0.9 s, one real hiccup (1.2 s) and short refills of its download buffer every 4 s.
const LG = {
  seekCostMs: 900,
  hiccups: [
    [5000, 1200],
    [9000, 400],
    [13000, 400],
    [17000, 400],
    [21000, 400],
    [25000, 400],
  ] as [number, number][],
};

test('sound on the computer: one network hiccup does not turn into a stall/seek loop', () => {
  const harmlessRate = simulate({ ...LG, audio: 'desktop' });
  const glitchyRate = simulate({ ...LG, audio: 'desktop', rateGlitchMs: 250 });
  console.info('desktop audio, rate harmless', summary(harmlessRate));
  console.info('desktop audio, rate glitches', summary(glitchyRate));
  for (const result of [harmlessRate, glitchyRate]) {
    assert.ok(result.metrics.hardSeeks <= 2, `hard seeks ${result.metrics.hardSeeks}`);
    assert.ok(result.metrics.stalls <= 6, `spontaneous stalls ${result.metrics.stalls}`);
    // Before the fix: 9 stalls, 3 hard seeks, 15 rate changes, 6.1 s frozen for 3.2 s of network hiccups.
    assert.ok(result.sim.frozenMs <= 5600, `frozen ${result.sim.frozenMs} ms`);
    // A hiccup plus one realignment seek at most, never a chain of them.
    assert.ok(result.sim.longestFreezeMs <= 1200 + 900, `longest freeze ${result.sim.longestFreezeMs} ms`);
  }
  // Rate nudges are held, not changed on every tick.
  assert.ok(glitchyRate.sim.rateChanges <= 8, `rate changes ${glitchyRate.sim.rateChanges}`);
  // Still within the seek tolerance of the sound at the end (rate nudges absorb the last hiccups).
  assert.ok(Math.abs(harmlessRate.metrics.driftMs ?? 0) < 1250, `drift ${harmlessRate.metrics.driftMs}`);
  assert.ok(harmlessRate.sim.maxDriftMs < 2500, `max drift ${harmlessRate.sim.maxDriftMs}`);
});

test('sound on the TV: after buffering it resumes where it stopped, without seeking or speeding up', () => {
  const result = simulate({ ...LG, audio: 'here', rateGlitchMs: 250 });
  console.info('tv audio', summary(result));
  assert.equal(result.metrics.hardSeeks, 0);
  assert.equal(result.sim.rateChanges, 0);
  assert.equal(result.metrics.stalls, 6);
  // The TV lost the hiccups' time and keeps that delay.
  assert.ok((result.metrics.driftMs ?? 0) > 2500, `drift ${result.metrics.driftMs}`);
});

test('sound on the TV: an explicit seek, pause and speed change from the remote still apply right away', () => {
  const result = simulate({
    ...LG,
    audio: 'here',
    script(time, desktop) {
      if (time === 8000) {
        desktop.time = 20;
        desktop.jump++;
      }
      if (time === 12000) desktop.paused = true;
      if (time === 14000) desktop.paused = false;
      if (time === 16000) desktop.rate = 1.5;
    },
  });
  // The explicit seek moved the TV to the requested place (drift back under a second right after it).
  assert.ok(result.sim.seeks >= 2);
  assert.equal(result.sim.video.playbackRate, 1.5);
  assert.equal(result.metrics.hardSeeks, 0, 'explicit seeks are not drift corrections');
});

test('sound on the TV with auto-next: the TV finishes its clip before the next one; a manual next is immediate', () => {
  const auto = simulate({
    ...LG,
    audio: 'here',
    clipSeconds: 12,
    loop: false,
    durationMs: 16000,
    script(_time, desktop) {
      if (desktop.id === 'MEDIA_aaaaaaaa' && desktop.time >= desktop.duration) {
        desktop.id = 'MEDIA_bbbbbbbb';
        desktop.time = 0;
      }
    },
  });
  const secondLoad = auto.sim.loads.findIndex(path => path.includes('MEDIA_bbbbbbbb'));
  assert.ok(secondLoad > 0, 'the next clip loaded');
  assert.ok((auto.sim.loadedAt[secondLoad] ?? 0) >= 11.8, `the TV was at ${auto.sim.loadedAt[secondLoad]} s of 12`);

  const manual = simulate({
    ...LG,
    audio: 'here',
    clipSeconds: 12,
    loop: false,
    durationMs: 6000,
    script(time, desktop) {
      if (time === 3000) {
        desktop.id = 'MEDIA_bbbbbbbb';
        desktop.time = 0;
      }
    },
  });
  const manualLoad = manual.sim.loads.findIndex(path => path.includes('MEDIA_bbbbbbbb'));
  assert.ok(manualLoad > 0, 'manual next loads at once');
  assert.ok((manual.sim.loadedAt[manualLoad] ?? 12) < 10, 'without finishing the first clip');
});
