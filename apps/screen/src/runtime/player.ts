/**
 * Playback controller of a screen: one explicit state machine per media generation.
 *
 *   idle → loading → playing ⇄ paused / buffering → (recovering | switching) → playing
 *                          ↘ unsupported | error | blocked
 *
 * - A new media (new opaque id) starts a generation with the planned source order from the relay.
 * - Snapshots of the same media never reload a working source (even when they list the original first again).
 * - A failing source is classified (network, expired, decode, unsupported, unauthorized, unavailable), retried a
 *   bounded number of times with backoff and jitter when the error is transient, otherwise abandoned for the next
 *   source; every abandoned source is reported so the relay re-plans without it.
 * - Two ways to follow the desktop:
 *   - "follow" while the sound plays on the computer: the picture must match the sound, so the shared clock
 *     (`screenClock`) corrects drift. Rate nudges move in rare 2 % steps; a drift seek aims ahead by the time this
 *     screen's seeks take, and does not repeat within SEEK_COOLDOWN (each seek empties a TV's decoder: seeking to
 *     catch up after a stall caused the next stall, the loop filmed on an LG TV).
 *   - "free" when the sound plays here or nowhere: the screen takes the desktop's position when a media starts or
 *     on an explicit seek, then plays at its own pace. After buffering it resumes where it stopped (no catch-up).
 *     With auto-next, it finishes its clip before the next one; a manual next is immediate.
 * - Stalls right after a seek or a load are counted apart (`seekStalls`): they say nothing about the network, so
 *   they never lower the quality.
 * - A native player that omits the page cookie (seen on TVs) gets source-bound tickets from then on, without a
 *   failed request per clip.
 *
 * ES5 style: compiled into screen-boot.js.
 */
import { nudgedRate, screenClock } from '@scrollkit/core/screen-clock';
import { MEDIA_TICKET_TTL_MS } from '@scrollkit/protocol/media-ticket';
import { backoff, headStatus, type MediaTraces, now, relayOffset, rtt } from './http';

export interface PlayerSource {
  id: string;
  path: string;
  label: string;
  format: string;
}

export interface PlayerMedia {
  id: string;
  key: string;
  jump: number;
  time: number;
  duration: number;
  stalled: boolean;
  loop: boolean;
  fit: string;
  sources: PlayerSource[];
}

export interface PlayerPlayback {
  /** Relay monotonic time when the snapshot was built (0 when unknown). */
  sentAt: number;
  paused: boolean;
  muted: boolean;
  rate: number;
  volume: number;
  age: number;
  audio: string;
  /** Exactly one of these is set when there is something to show. */
  media: PlayerMedia | null;
  unavailable: boolean;
  unsupported: boolean;
}

export interface PlayerEvent {
  event: string;
  media: string;
  source: string;
  error: string;
}

export interface PlayerHooks {
  /** A source started or failed: the runtime reports it to the relay right away. */
  report(event: PlayerEvent): void;
  /** Something visible changed (message, audio button). */
  changed(): void;
}

export interface PlayerMetrics {
  state: string;
  media: string;
  source: string;
  label: string;
  startupMs: number | null;
  bufferingMs: number;
  playingMs: number;
  stalls: number;
  /** Buffering right after a seek or a (re)load: caused by the screen itself, not by the network. */
  seekStalls: number;
  hardSeeks: number;
  rateChanges: number;
  /** Measured time a seek takes on this screen (ms, 0 until measured). */
  seekCostMs: number;
  /** `follow` (sound on the computer) or `free`. */
  sync: string;
  /** How the native player reaches the media: `cookie`, `ticket`, or '' before the first frame. */
  access: string;
  driftMs: number | null;
  droppedFrames: number | null;
  decodedFrames: number | null;
  audible: boolean;
  audioBlocked: boolean;
  playBlocked: boolean;
  videoWidth: number;
  videoHeight: number;
  lastError: string;
  lastAttempt: string;
  mediaTraces: MediaTraces | null;
}

interface Generation {
  media: PlayerMedia;
  index: number;
  failed: { [id: string]: boolean };
  retries: number;
  loadAt: number;
  startupMs: number | null;
  bufferingSince: number;
  bufferingMs: number;
  playingMs: number;
  stalls: number;
  seekStalls: number;
  bufferingFromSeek: boolean;
  hardSeeks: number;
  needsPosition: boolean;
  /** Position to restore after a reload in free mode (-1: take the desktop's). */
  resumeAt: number;
  /** Full rounds over the sources after network failures. */
  rounds: number;
  restartAt: number;
  appliedJump: number;
  retryAt: number;
  checking: boolean;
  ticketPath: string;
  ticketAt: number;
}

/** Buffering longer than this while playing abandons the source for the next (lower) one, when there is one. */
var BUFFER_LIMIT = 4000;
/** Same, for buffering that follows a seek or a load (a slow seek is not a slow network). */
var SEEK_BUFFER_LIMIT = 8000;
/** Buffering that starts this soon after a seek or a load is the seek's own cost. */
var SEEK_SETTLE = 2500;
/** After a drift seek, small drift is left to rate nudges for this long. */
var SEEK_COOLDOWN = 8000;
/** Drift that still justifies a seek during the cooldown. */
var SEEK_COOLDOWN_DRIFT = 4;
/** Minimum time between two automatic rate changes. */
var RATE_HOLD = 2000;
/** Full retries of every source after network failures, before showing a connection message. */
var NETWORK_ROUNDS = 3;
/** With auto-next in free mode, the desktop is "at the end" of a clip within this margin (seconds). */
var END_MARGIN = 1.2;
/** Longest wait for this screen to finish its clip once the desktop moved on (ms). */
var FINISH_LIMIT = 30000;
var MAX_RETRIES = 2;
/** The desktop reports `stalled` while it buffers; the screen waits this long before following. */
var DESKTOP_STALL_GRACE = 360;
/** A snapshot older than this means the desktop or the relay went away. */
export var SNAPSHOT_TIMEOUT = 9000;

export function createPlayer(video: HTMLVideoElement, hooks: PlayerHooks, options: { noRateControl: () => boolean }) {
  var generation: Generation | null = null;
  var playback: PlayerPlayback | null = null;
  var receivedAt = 0;
  var stalledSince = 0;
  var state = 'idle';
  var lastError = '';
  var lastAttempt = '';
  var mediaTraces: MediaTraces | null = null;
  var drift: number | null = null;
  var audioWanted = false;
  var audioBlocked = false;
  var playBlocked = false;
  var playing: { catch?: unknown } | null = null;
  var lastTick = now();
  var seekIssuedAt = 0;
  var seekPending = false;
  var lastDriftSeekAt = -1e9;
  var lastRateChangeAt = -1e9;
  var rateChanges = 0;
  var seekCost = 0;
  var lastPosition = -1;
  /** The native player needed a ticket once: later sources start with one. */
  var ticketFirst = false;
  var access = '';
  /** In free mode with auto-next: the desktop's next media, held until this screen finishes its clip. */
  var pending: PlayerPlayback | null = null;
  var pendingSince = 0;

  function setState(next: string): void {
    if (state === next) return;
    state = next;
    hooks.changed();
  }

  /** The picture must match sound that plays on the computer. */
  function following(value: PlayerPlayback | null): boolean {
    return Boolean(value && value.audio === 'desktop' && !value.muted);
  }

  function seekTo(position: number): void {
    try {
      video.currentTime = position;
    } catch (_error) {}
    seekIssuedAt = now();
    seekPending = true;
  }

  function setRate(value: number): void {
    if (options.noRateControl() || video.playbackRate === value) return;
    try {
      video.playbackRate = value;
      rateChanges++;
      lastRateChangeAt = now();
    } catch (_error) {
      // Unsupported rates are ignored by some decoders.
    }
  }

  function current(): PlayerSource | null {
    if (!generation) return null;
    return generation.media.sources[generation.index] || null;
  }

  function stop(): void {
    if (video.getAttribute('src')) {
      try {
        video.pause();
      } catch (_error) {}
      video.removeAttribute('src');
      try {
        video.load();
      } catch (_error) {}
    }
  }

  function openSource(path: string): void {
    video.src = path;
    try {
      video.load();
    } catch (_error) {}
  }

  function load(index: number): boolean {
    if (!generation) return false;
    var sources = generation.media.sources;
    for (var next = index; next < sources.length; next++) {
      var source = sources[next];
      if (!source || generation.failed[source.id]) continue;
      generation.index = next;
      generation.retries = 0;
      generation.retryAt = 0;
      generation.checking = false;
      generation.ticketPath = '';
      generation.ticketAt = 0;
      generation.loadAt = now();
      generation.bufferingSince = now();
      generation.needsPosition = true;
      playBlocked = false;
      seekIssuedAt = now();
      setState(next === 0 && state !== 'switching' ? 'loading' : 'switching');
      if (ticketFirst) openWithTicket(source.path);
      else openSource(source.path);
      return true;
    }
    return false;
  }

  /** The native player omits the page cookie: ask for a source-bound ticket first, then open the file with it. */
  function openWithTicket(path: string): void {
    var forGeneration: Generation | null = generation;
    if (!forGeneration) return;
    forGeneration.checking = true;
    headStatus(path, function (status, ticket) {
      if (!forGeneration || generation !== forGeneration) return;
      var source = current();
      if (!source || source.path !== path) return;
      forGeneration.checking = false;
      if (status >= 200 && status < 300 && ticket) {
        forGeneration.ticketPath = path + '?play=' + ticket;
        forGeneration.ticketAt = now();
        openSource(forGeneration.ticketPath);
      } else openSource(path);
    });
  }

  function hasNext(): boolean {
    if (!generation) return false;
    var sources = generation.media.sources;
    for (var next = generation.index + 1; next < sources.length; next++) {
      var source = sources[next];
      if (source && !generation.failed[source.id]) return true;
    }
    return false;
  }

  /** Abandons the current source; reports it and moves to the next one. */
  function abandon(error: string): void {
    if (!generation) return;
    var source = current();
    lastError = error;
    // A network failure of the last source is not the file's fault: keep it and try every source again later,
    // so the relay does not plan it away.
    if (error === 'network' && !hasNext()) {
      generation.rounds++;
      generation.failed = {};
      generation.retryAt = 0;
      generation.restartAt = now() + backoff(Math.min(generation.rounds, 4), 2000, 15000);
      stop();
      setState(generation.rounds > NETWORK_ROUNDS ? 'error' : 'recovering');
      return;
    }
    if (source) {
      generation.failed[source.id] = true;
      hooks.report({ event: 'failed', media: generation.media.id, source: source.id, error: error });
    }
    if (!load(generation.index + 1)) {
      stop();
      setState(error === 'unauthorized' ? 'error' : 'unsupported');
    }
  }

  function retry(): void {
    if (!generation) return;
    var source = current();
    if (!source) return;
    generation.retries++;
    rememberPosition();
    generation.needsPosition = true;
    generation.bufferingSince = now();
    seekIssuedAt = now();
    setState('recovering');
    // Same source again; a new src assignment restarts the request (the browser keeps the position target).
    openSource(generation.ticketPath || source.path);
  }

  /** Classifies a media error with the HTTP status of its source, then retries, waits or falls back. */
  function onError(): void {
    if (!generation || generation.checking) return;
    var source = current();
    if (!source) return;
    var path = source.path;
    var label = source.format || source.label;
    var sourceId = source.id;
    var code = video.error ? video.error.code : 0;
    var forGeneration = generation;
    var forPath = video.getAttribute('src');
    forGeneration.checking = true;
    headStatus(path, function (status, ticket, traces) {
      if (generation !== forGeneration || video.getAttribute('src') !== forPath) return;
      forGeneration.checking = false;
      mediaTraces = traces;
      lastAttempt =
        (label || 'MP4') + ' · ' + (forGeneration.ticketPath ? 'ticket' : 'direct') + ' · HTML5 ' + code + ' · HEAD ' + status;
      if (status === 401 || status === 403) {
        lastError = 'unauthorized';
        stop();
        setState('error');
        hooks.report({ event: 'failed', media: forGeneration.media.id, source: sourceId, error: 'unauthorized' });
        return;
      }
      if (status === 410) return abandon('expired');
      if (status === 404) return abandon('unavailable');
      // A TV's native decoder can use a separate HTTP stack. Retry the same file once with a short-lived,
      // source-bound authorization, obtained through the browser's paired XHR session.
      if (
        status >= 200 &&
        status < 300 &&
        ticket &&
        (!forGeneration.ticketPath || now() - forGeneration.ticketAt > MEDIA_TICKET_TTL_MS - 10000)
      ) {
        forGeneration.ticketPath = path + '?play=' + ticket;
        forGeneration.ticketAt = now();
        forGeneration.retries = 0;
        forGeneration.retryAt = 0;
        forGeneration.loadAt = now();
        forGeneration.bufferingSince = now();
        rememberPosition();
        forGeneration.needsPosition = true;
        seekIssuedAt = now();
        playBlocked = false;
        openSource(forGeneration.ticketPath);
        setState('switching');
        return;
      }
      var transient = status === 0 || status === 409 || status === 429 || status >= 500 || code === 2;
      if (transient && forGeneration.retries < MAX_RETRIES) {
        forGeneration.retryAt = now() + backoff(forGeneration.retries, 600, 5000);
        setState('recovering');
        return;
      }
      abandon(transient ? 'network' : code === 3 ? 'decode' : 'unsupported');
    });
  }

  function tryPlay(): void {
    if (!video.paused || playing || playBlocked) return;
    var result: { then?: unknown; catch?: unknown } | undefined;
    try {
      result = video.play() as unknown as { then?: unknown; catch?: unknown } | undefined;
    } catch (_error) {
      result = undefined;
    }
    if (!result || typeof result.then !== 'function') return;
    playing = result;
    (result as Promise<void>).then(
      function () {
        playing = null;
      },
      function (error: { name?: string }) {
        playing = null;
        if (!error || error.name !== 'NotAllowedError') return;
        if (!video.muted) {
          // Sound is not allowed without a gesture: play muted and ask for a press.
          audioBlocked = true;
          video.muted = true;
          hooks.changed();
          tryPlay();
        } else {
          playBlocked = true;
          setState('blocked');
        }
      },
    );
  }

  function applyAudio(): void {
    if (!playback) return;
    var route = playback.audio;
    var wanted = audioWanted && route !== 'other' && route !== 'off' && !audioBlocked;
    var muted = !wanted || playback.muted;
    if (video.muted !== muted) video.muted = muted;
    if (typeof playback.volume === 'number' && video.volume !== playback.volume) {
      try {
        video.volume = playback.volume;
      } catch (_error) {
        // Some TV browsers expose a read-only volume.
      }
    }
  }

  /** In free mode, a reload resumes where this screen was, not where the desktop is. */
  function rememberPosition(): void {
    if (!generation) return;
    generation.resumeAt = !following(playback) && generation.startupMs !== null && video.currentTime > 0 ? video.currentTime : -1;
  }

  function sync(): void {
    var media = playback && playback.media;
    if (!playback || !media || !generation) return;
    var time = now();
    if (time - receivedAt > SNAPSHOT_TIMEOUT) {
      try {
        video.pause();
      } catch (_error) {}
      setState('disconnected');
      return;
    }
    if (pending && finished(time)) {
      startPending();
      return;
    }
    if (generation.restartAt) {
      if (time >= generation.restartAt) {
        generation.restartAt = 0;
        if (!load(0)) setState('unsupported');
      }
      return;
    }
    if (generation.retryAt && time >= generation.retryAt) {
      generation.retryAt = 0;
      retry();
      return;
    }
    var follow = following(playback);
    var running = !playback.paused;
    // A TV can report readyState 2 while frames keep coming: only a still picture is buffering.
    var position = video.currentTime;
    var moving = lastPosition >= 0 && Math.abs(position - lastPosition) > 0.01 && !video.seeking;
    lastPosition = position;
    var buffering = running && (video.seeking || (video.readyState < 3 && !moving));
    if (seekPending && video.readyState >= 3 && !video.seeking) {
      seekPending = false;
      var cost = time - seekIssuedAt;
      if (cost > 0 && cost < 10000) seekCost = seekCost ? Math.round(seekCost * 0.6 + cost * 0.4) : Math.round(cost);
    }
    if (buffering) {
      if (!generation.bufferingSince) {
        generation.bufferingSince = time;
        generation.bufferingFromSeek = time - seekIssuedAt < SEEK_SETTLE;
        if (generation.startupMs !== null) {
          if (generation.bufferingFromSeek) generation.seekStalls++;
          else generation.stalls++;
        }
      }
    } else if (generation.bufferingSince) {
      if (generation.startupMs !== null && !generation.bufferingFromSeek)
        generation.bufferingMs += time - generation.bufferingSince;
      generation.bufferingSince = 0;
    }
    // A source that cannot keep up gives way to the next (smaller) one: the plan orders sources that way.
    if (
      buffering &&
      generation.bufferingSince &&
      time - generation.bufferingSince > (generation.bufferingFromSeek ? SEEK_BUFFER_LIMIT : BUFFER_LIMIT) &&
      generation.index + 1 < media.sources.length &&
      !generation.checking &&
      state !== 'recovering'
    ) {
      abandon('network');
      return;
    }
    applyAudio();
    if (video.error) return;
    // Some TV browsers defer their first media request until play() even with preload="auto".
    if (video.readyState === 0) {
      if (running && !generation.checking && !generation.retryAt && video.getAttribute('src')) tryPlay();
      return;
    }
    var holdForDesktop = follow && stalledSince && time - stalledSince >= DESKTOP_STALL_GRACE;
    var jumped = generation.appliedJump !== media.jump;
    var forceSeek = generation.needsPosition || jumped;
    // Time since the relay built the snapshot: exact with a clock offset estimate, else local time plus half an RTT.
    var offset = relayOffset();
    var elapsed =
      offset !== null && playback.sentAt
        ? Math.max(0, Math.min(10000, time + offset - playback.sentAt))
        : time - receivedAt + rtt() / 2;
    var plan = screenClock(
      {
        paused: playback.paused,
        rate: playback.rate,
        age: playback.age,
        media: {
          time: media.time,
          duration: media.duration,
          stalled: Boolean(media.stalled && holdForDesktop),
          loop: media.loop,
        },
      },
      elapsed,
      video.currentTime,
      video.duration,
      forceSeek && (follow || jumped || generation.resumeAt < 0),
      { noRateControl: options.noRateControl() },
    );
    if (generation.startupMs !== null && plan.running) drift = Math.abs(plan.drift) * 1000;
    var target: number | undefined;
    var rate = playback.rate;
    if (follow) {
      target = plan.seek;
      if (target !== undefined && !forceSeek && plan.running) {
        // Drift correction: never twice in a row on a screen whose seeks stall it; aim where the desktop will be.
        if (time - lastDriftSeekAt < SEEK_COOLDOWN && Math.abs(plan.drift) < SEEK_COOLDOWN_DRIFT) target = undefined;
        else {
          var length = isFinite(video.duration) && video.duration > 0 ? video.duration : media.duration;
          var ahead = target + (seekCost / 1000) * playback.rate;
          target = length > 0 && ahead >= length ? target : ahead;
        }
      }
      if (target === undefined && plan.running && !forceSeek && !options.noRateControl()) {
        rate = nudgedRate(playback.rate, plan.drift);
        // Hold a nudge: rate changes are rare, except to come back to the chosen speed or follow a new one.
        var chosen = Math.abs(video.playbackRate - playback.rate) > 0.06;
        if (!chosen && rate !== video.playbackRate && time - lastRateChangeAt < RATE_HOLD) rate = video.playbackRate;
      }
    } else if (forceSeek) {
      // Free mode: explicit seeks and new media take the desktop's position; reloads resume this screen's own.
      target =
        jumped || generation.resumeAt < 0
          ? plan.seek
          : Math.abs(generation.resumeAt - video.currentTime) > 0.25
            ? generation.resumeAt
            : undefined;
    }
    if (!video.seeking && (forceSeek || video.readyState >= 3 || !plan.running)) {
      if (target !== undefined) {
        seekTo(target);
        if (!forceSeek) {
          generation.hardSeeks++;
          lastDriftSeekAt = time;
        }
      }
      generation.appliedJump = media.jump;
      generation.needsPosition = false;
      generation.resumeAt = -1;
    }
    setRate(rate);
    var shouldRun = follow ? plan.running : running;
    if (!shouldRun && video.readyState >= 2 && (state === 'loading' || state === 'switching' || state === 'recovering')) {
      started();
      setState('paused');
    }
    if (shouldRun) {
      if (!pending || !video.ended) tryPlay();
      if (state === 'paused') setState('playing');
    } else {
      if (!video.paused) video.pause();
      if (state === 'playing') setState('paused');
    }
    if (state === 'playing' && buffering) setState('buffering');
    if (state === 'buffering' && !buffering) setState('playing');
  }

  /** This screen reached the end of the clip the desktop already left (or waited long enough). */
  function finished(time: number): boolean {
    var length = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    return Boolean(video.ended) || (length > 0 && video.currentTime >= length - 0.15) || time - pendingSince > FINISH_LIMIT;
  }

  function startPending(): void {
    var next = pending;
    pending = null;
    if (!next || !next.media) return;
    // The desktop moved on by itself: start the next clip from its beginning, at this screen's pace.
    begin(next, receivedAt);
    if (generation) generation.resumeAt = 0;
    sync();
  }

  /** The desktop left a clip that ended by itself (auto-next) while this screen still plays it. */
  function finishFirst(value: PlayerPlayback, at: number): boolean {
    var previous = playback;
    if (!generation || !previous || !previous.media || following(value) || previous.media.loop) return false;
    if (generation.startupMs === null || (state !== 'playing' && state !== 'buffering')) return false;
    var old = previous.media;
    var desktopAt = old.time + (previous.paused ? 0 : ((at - receivedAt + previous.age) / 1000) * previous.rate);
    var length = isFinite(video.duration) && video.duration > 0 ? video.duration : old.duration;
    return old.duration > 0 && desktopAt >= old.duration - END_MARGIN && video.currentTime < length - 0.3;
  }

  /** Copy of a snapshot that keeps this screen on the media it plays (ES5: no spread). */
  function holding(value: PlayerPlayback, media: PlayerMedia): PlayerPlayback {
    return {
      sentAt: value.sentAt,
      paused: value.paused,
      muted: value.muted,
      rate: value.rate,
      volume: value.volume,
      age: value.age,
      audio: value.audio,
      media: media,
      unavailable: false,
      unsupported: false,
    };
  }

  function begin(value: PlayerPlayback, at: number): void {
    var media = value.media;
    playback = value;
    receivedAt = at;
    if (!media) return;
    video.loop = media.loop !== false;
    video.setAttribute('data-fit', media.fit === 'fill' ? 'fill' : 'contain');
    generation = {
      media: media,
      index: 0,
      failed: {},
      retries: 0,
      loadAt: now(),
      startupMs: null,
      bufferingSince: 0,
      bufferingMs: 0,
      playingMs: 0,
      stalls: 0,
      seekStalls: 0,
      bufferingFromSeek: false,
      hardSeeks: 0,
      needsPosition: true,
      resumeAt: -1,
      rounds: 0,
      restartAt: 0,
      appliedJump: -1,
      retryAt: 0,
      checking: false,
      ticketPath: '',
      ticketAt: 0,
    };
    audioBlocked = false;
    drift = null;
    lastError = '';
    lastAttempt = '';
    mediaTraces = null;
    lastPosition = -1;
    lastDriftSeekAt = -1e9;
    if (!load(0)) {
      stop();
      setState('unsupported');
    }
    hooks.changed();
  }

  /** First frame of a source (playing, or shown paused): measure startup and confirm the source to the relay. */
  function started(): void {
    if (!generation || generation.startupMs !== null) return;
    generation.startupMs = Math.round(now() - generation.loadAt);
    access = generation.ticketPath ? 'ticket' : 'cookie';
    if (generation.ticketPath) ticketFirst = true;
    var source = current();
    if (source) hooks.report({ event: 'started', media: generation.media.id, source: source.id, error: '' });
  }

  video.addEventListener('playing', function () {
    if (!generation) return;
    started();
    lastError = '';
    setState('playing');
  });
  video.addEventListener('pause', function () {
    if (state === 'playing') setState('paused');
  });
  video.addEventListener('error', function () {
    if (video.getAttribute('src')) onError();
  });
  video.addEventListener('loadedmetadata', sync);
  video.addEventListener('canplay', sync);
  video.addEventListener('seeked', sync);
  // Auto-next in free mode: the end of this screen's clip starts the one the desktop already moved to.
  video.addEventListener('ended', sync);

  return {
    /** Applies a snapshot. `receivedAt` is the local monotonic time it arrived. */
    update: function (value: PlayerPlayback, at: number): void {
      var media = value.media;
      if (!media) {
        pending = null;
        playback = value;
        receivedAt = at;
        generation = null;
        stop();
        setState(value.unsupported ? 'unsupported' : 'idle');
        return;
      }
      if (media.stalled) {
        if (!stalledSince) stalledSince = at;
      } else stalledSince = 0;
      if (generation && generation.media.id !== media.id) {
        // Auto-next in free mode: finish this clip first. Any newer change (another clip, a seek) is manual.
        if (pending && pending.media && pending.media.id === media.id && pending.media.jump === media.jump) {
          pending = value;
          playback = holding(value, generation.media);
          receivedAt = at;
          sync();
          return;
        }
        if (!pending && finishFirst(value, at)) {
          pending = value;
          pendingSince = at;
          playback = holding(value, generation.media);
          receivedAt = at;
          sync();
          return;
        }
      }
      pending = null;
      if (!generation || generation.media.id !== media.id) {
        begin(value, at);
        return;
      }
      playback = value;
      receivedAt = at;
      video.loop = media.loop !== false;
      video.setAttribute('data-fit', media.fit === 'fill' ? 'fill' : 'contain');
      // Same media: keep the source that plays. Only follow a new order when the current source disappeared
      // (revoked) — never reload the first source because a snapshot lists it again.
      var playingSource = current();
      generation.media = media;
      var found = -1;
      for (var index = 0; index < media.sources.length; index++) {
        var candidate = media.sources[index];
        if (candidate && playingSource && candidate.id === playingSource.id) found = index;
      }
      if (found >= 0) generation.index = found;
      else if (!generation.restartAt && !load(0)) {
        stop();
        setState('unsupported');
      }
      sync();
    },
    /** Opaque id of the media this screen shows (it can still be finishing the previous one). */
    showing: function (): string {
      return generation ? generation.media.id : '';
    },
    tick: function (): void {
      var time = now();
      if (generation && state === 'playing') generation.playingMs += time - lastTick;
      lastTick = time;
      sync();
    },
    /** The person pressed the sound button (a user gesture: the only moment some browsers allow sound). */
    setAudioWanted: function (wanted: boolean, gesture: boolean): void {
      audioWanted = wanted;
      if (gesture) {
        audioBlocked = false;
        playBlocked = false;
        if (wanted && playback && playback.audio !== 'other' && playback.audio !== 'off') video.muted = false;
        if (playback && !playback.paused) tryPlay();
        if (state === 'blocked') setState('loading');
      }
      applyAudio();
      hooks.changed();
    },
    audioWanted: function (): boolean {
      return audioWanted;
    },
    stop: function (): void {
      pending = null;
      generation = null;
      playback = null;
      stop();
      setState('idle');
    },
    metrics: function (): PlayerMetrics {
      var quality = (video as { getVideoPlaybackQuality?: () => { droppedVideoFrames: number; totalVideoFrames: number } })
        .getVideoPlaybackQuality;
      var frames = typeof quality === 'function' ? quality.call(video) : null;
      var source = current();
      return {
        state: state,
        media: generation ? generation.media.id : '',
        source: source ? source.id : '',
        label: source ? source.label : '',
        startupMs: generation ? generation.startupMs : null,
        bufferingMs: generation ? Math.round(generation.bufferingMs) : 0,
        playingMs: generation ? Math.round(generation.playingMs) : 0,
        stalls: generation ? generation.stalls : 0,
        seekStalls: generation ? generation.seekStalls : 0,
        hardSeeks: generation ? generation.hardSeeks : 0,
        rateChanges: rateChanges,
        seekCostMs: seekCost,
        sync: following(playback) ? 'follow' : 'free',
        access: access,
        driftMs: drift === null ? null : Math.round(drift),
        droppedFrames: frames ? frames.droppedVideoFrames : null,
        decodedFrames: frames ? frames.totalVideoFrames : null,
        audible: Boolean(!video.muted && !video.paused && video.readyState >= 2 && !audioBlocked),
        audioBlocked: audioBlocked,
        playBlocked: playBlocked,
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
        lastError: lastError,
        lastAttempt: lastAttempt,
        mediaTraces: mediaTraces,
      };
    },
  };
}

export type Player = ReturnType<typeof createPlayer>;
