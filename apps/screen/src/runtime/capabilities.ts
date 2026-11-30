/**
 * Capability detection of a receiver: what this browser says it can decode (canPlayType, MediaSource), how it can
 * talk to the relay, and its display. Cheap and synchronous: nothing is benchmarked when the page opens. Answers
 * are hints: real playback later confirms or refutes them (the relay learns from the runtime's reports).
 *
 * Collected on purpose: only what the planner needs, coarse values (rounded downlink, no GPU, no device model).
 * ES5 style: compiled into screen-boot.js.
 */
import { ENGINE_PROTOCOL, MEDIA_PROBE_KEYS, MEDIA_PROBES } from '@scrollkit/protocol/probes';

export interface RuntimeCapabilities {
  protocol: number;
  runtime: string;
  media: { [probe: string]: string };
  mse: string;
  playbackRate: string;
  autoplay: string;
  transport: { sse: boolean; fetch: boolean; xhr: boolean; websocket: boolean };
  display: { width: number; height: number; pixelRatio: number };
  features: { fullscreen: boolean; frameCallbacks: boolean; monotonicClock: boolean; playbackQuality: boolean };
  network: { saveData: boolean; downlinkMbps: number };
}

/** Container-only probes can never answer more than "maybe". */
var CONTAINERS: { [probe: string]: boolean } = { mp4: true, webm: true, hls: true };

function canPlay(video: HTMLVideoElement, probe: string): string {
  var type = (MEDIA_PROBES as { [key: string]: string })[probe] || '';
  var answer = '';
  try {
    answer = video.canPlayType ? video.canPlayType(type) : '';
  } catch (_error) {
    return 'unknown';
  }
  if (answer === 'probably') return 'supported';
  if (answer === 'maybe') return CONTAINERS[probe] ? 'supported' : 'unknown';
  return 'unsupported';
}

function rateControl(): string {
  try {
    var probe = document.createElement('video');
    probe.playbackRate = 1.05;
    return Math.abs(probe.playbackRate - 1.05) < 0.001 ? 'supported' : 'unsupported';
  } catch (_error) {
    return 'unsupported';
  }
}

export function detectCapabilities(video: HTMLVideoElement): RuntimeCapabilities {
  var media: { [probe: string]: string } = {};
  for (var index = 0; index < MEDIA_PROBE_KEYS.length; index++) {
    var key = MEDIA_PROBE_KEYS[index];
    if (key) media[key] = canPlay(video, key);
  }
  var w = window as unknown as {
    MediaSource?: unknown;
    EventSource?: unknown;
    fetch?: unknown;
    WebSocket?: unknown;
    devicePixelRatio?: number;
  };
  var nav = navigator as unknown as { connection?: { saveData?: boolean; downlink?: number } };
  var connection = nav.connection;
  var element = document.documentElement as HTMLElement & { webkitRequestFullscreen?: unknown };
  var screenInfo = window.screen;
  return {
    protocol: ENGINE_PROTOCOL,
    runtime: 'legacy',
    media: media,
    mse: w.MediaSource ? 'supported' : 'unsupported',
    playbackRate: rateControl(),
    autoplay: 'unknown',
    transport: {
      sse: typeof w.EventSource === 'function',
      fetch: typeof w.fetch === 'function',
      xhr: typeof XMLHttpRequest !== 'undefined',
      websocket: typeof w.WebSocket === 'function',
    },
    display: {
      width: Math.round((screenInfo && screenInfo.width) || window.innerWidth || 0),
      height: Math.round((screenInfo && screenInfo.height) || window.innerHeight || 0),
      pixelRatio: Math.round((w.devicePixelRatio || 1) * 100) / 100,
    },
    features: {
      fullscreen: Boolean(element && (element.requestFullscreen || element.webkitRequestFullscreen)),
      frameCallbacks: typeof (video as { requestVideoFrameCallback?: unknown }).requestVideoFrameCallback === 'function',
      monotonicClock: Boolean(window.performance && typeof window.performance.now === 'function'),
      playbackQuality: typeof (video as { getVideoPlaybackQuality?: unknown }).getVideoPlaybackQuality === 'function',
    },
    network: {
      saveData: Boolean(connection && connection.saveData),
      downlinkMbps: connection && typeof connection.downlink === 'number' ? Math.round(connection.downlink) : 0,
    },
  };
}
