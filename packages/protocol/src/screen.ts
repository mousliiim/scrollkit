/**
 * Snapshots the relay sends to external screens (receivers). No Zod here: TV-facing contract.
 *
 * Media sources are opaque relay paths (`/api/media/<media id>/<source id>`): receivers never see platform URLs.
 * `url` and `fallbacks` repeat the planned order of `sources` for runtimes that only read paths.
 */
import type { Container, VideoCodec } from '@scrollkit/platform-sdk';
import { type QualityMode, qualityMode } from './engine';
import { type ScreenMediaDetails, screenMediaDetails } from './media';
import { ENGINE_PROTOCOL } from './probes';
import { boundedText, isFiniteNumber, record, type UnknownRecord } from './values';

export interface ReceiverSource {
  id: string;
  path: string;
  container: Container;
  videoCodec: VideoCodec;
  /** Pixel size and bits per second when the platform reports them (0 when unknown). */
  width: number;
  height: number;
  bitrate: number;
  /** `720p`-style label for people. */
  label: string;
}

export interface ReceiverMedia extends ScreenMediaDetails {
  /** Opaque media id, valid for this receiver and this desktop session only. */
  id: string;
  url: string;
  fallbacks: string[];
  /** Sources in planned order: the receiver tries them in this order. */
  sources: ReceiverSource[];
  /** Why the planner chose the first source (diagnostics, plain words). */
  reason: string;
}

export type ReceiverMediaState = ReceiverMedia | { unavailable: true } | { unsupported: true; reason: string };

/** Where the sound plays: the desktop, this screen, another screen, or nowhere (muted everywhere). */
export type AudioRoute = 'desktop' | 'here' | 'other' | 'off';

/** Playback relayed to a screen. `age` is the time since the desktop sampled it, in ms, when the relay sent it. */
export interface ScreenPlayback {
  paused: boolean;
  muted: boolean;
  rate: number;
  volume: number;
  age: number;
  /** Desktop session epoch: a new value means a new session (state from an older one is obsolete). */
  epoch: number;
  /** Increases with every snapshot of an epoch; older or equal values are ignored. */
  seq: number;
  audio: AudioRoute;
  quality: QualityMode;
  media: ReceiverMediaState | null;
}

export interface ScreenDevice {
  id: string;
  name: string;
}

export type ScreenSnapshot =
  | { phase: 'pending'; code: string }
  | { phase: 'connected'; v: number; now: number; device: ScreenDevice; audioWanted: boolean; playback?: ScreenPlayback }
  | { phase: 'expired' };

/** Media paths handed to screens. */
export const RECEIVER_MEDIA_PATH = /^\/api\/media\/[\w-]{8,48}\/[\w-]{1,48}$/;
const OPAQUE = /^[\w-]{1,48}$/;
const AUDIO_ROUTES: readonly AudioRoute[] = ['desktop', 'here', 'other', 'off'];

const size = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1e9 ? value : 0;

function receiverSource(value: unknown): ReceiverSource | null {
  const input = record(value);
  if (!input || typeof input.id !== 'string' || !OPAQUE.test(input.id)) return null;
  if (typeof input.path !== 'string' || !RECEIVER_MEDIA_PATH.test(input.path)) return null;
  const container = input.container;
  const codec = input.videoCodec;
  return {
    id: input.id,
    path: input.path,
    container: container === 'mp4' || container === 'webm' || container === 'mpegts' ? container : 'unknown',
    videoCodec: codec === 'avc' || codec === 'hevc' || codec === 'vp8' || codec === 'vp9' || codec === 'av1' ? codec : 'unknown',
    width: size(input.width),
    height: size(input.height),
    bitrate: size(input.bitrate),
    label: boundedText(input.label, 16),
  };
}

function receiverMedia(media: UnknownRecord): ReceiverMediaState | null {
  if (media.unavailable === true) return { unavailable: true };
  if (media.unsupported === true) return { unsupported: true, reason: boundedText(media.reason, 160) };
  if (typeof media.id !== 'string' || !OPAQUE.test(media.id)) return null;
  const sources = (Array.isArray(media.sources) ? media.sources.slice(0, 16) : []).flatMap(item => {
    const source = receiverSource(item);
    return source ? [source] : [];
  });
  const [first, ...rest] = sources;
  if (!first) return null;
  return {
    ...screenMediaDetails(media),
    id: media.id,
    url: first.path,
    fallbacks: rest.map(source => source.path),
    sources,
    reason: boundedText(media.reason, 160),
  };
}

/** Parses `GET /api/screen/status`, `POST /api/screen/request` and SSE `/api/screen/events` payloads. */
export function screenSnapshot(value: unknown): ScreenSnapshot {
  const input = record(value);
  if (input?.phase === 'pending' && typeof input.code === 'string' && /^\d{6}$/.test(input.code)) {
    return { phase: 'pending', code: input.code };
  }
  if (input?.phase !== 'connected') return { phase: 'expired' };
  const device = record(input.device);
  const connected = {
    phase: 'connected' as const,
    v: typeof input.v === 'number' && Number.isSafeInteger(input.v) ? Math.min(input.v, ENGINE_PROTOCOL) : 1,
    now: isFiniteNumber(input.now) && input.now >= 0 ? input.now : 0,
    device: {
      id: typeof device?.id === 'string' && OPAQUE.test(device.id) ? device.id : '',
      name: boundedText(device?.name, 40),
    },
    audioWanted: input.audioWanted === true,
  };
  const playback = record(input.playback);
  if (!playback) return connected;
  const media = record(playback.media);
  const audio = playback.audio;
  return {
    ...connected,
    playback: {
      paused: playback.paused !== false,
      muted: playback.muted === true,
      rate: isFiniteNumber(playback.rate) ? playback.rate : 1,
      volume: isFiniteNumber(playback.volume) ? Math.max(0, Math.min(1, playback.volume)) : 1,
      age: isFiniteNumber(playback.age) ? Math.max(0, playback.age) : 0,
      epoch: size(playback.epoch),
      seq: size(playback.seq),
      audio: typeof audio === 'string' && (AUDIO_ROUTES as readonly string[]).includes(audio) ? (audio as AudioRoute) : 'desktop',
      quality: qualityMode(playback.quality),
      media: media ? receiverMedia(media) : null,
    },
  };
}
