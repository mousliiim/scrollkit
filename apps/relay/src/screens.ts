/**
 * Screens hub: everything the relay does for paired receivers.
 *
 * - plans playback per receiver (its own source order, from its capabilities, failures, mode and throughput) and
 *   keeps that plan stable for a media until something relevant changes (a failure, a new mode or profile);
 * - builds versioned snapshots (epoch + sequence) and pushes them over one event stream per receiver; a slow
 *   receiver only blocks itself (its stream is closed when its backlog grows);
 * - routes audio: one screen at most owns the sound, only once it reports that it really plays sound;
 * - turns receiver reports into learned capabilities, failures, quality decisions and diagnostics;
 * - asks the prefetcher for the start of what probably comes next, per receiver plan.
 */
import type { ServerResponse } from 'node:http';
import { type PlaybackPlan, planPlayback, shortSide } from '@scrollkit/core/media';
import type { MediaDelivery } from '@scrollkit/platform-sdk';
import {
  type AudioRoute,
  type DesktopMedia,
  ENGINE_PROTOCOL,
  type ReceiverMediaState,
  type ReceiverReport,
  type ReceiverSource,
  type RemoteStatus,
  type ScreenPlayback,
  type ScreenSnapshot,
} from '@scrollkit/protocol';
import type { Device, DeviceRegistry } from './devices';
import { BASE_HEADERS } from './http';
import type { MediaCache } from './media/cache';
import type { Prefetcher, PrefetchTarget } from './media/prefetch';
import type { MediaRegistry, RegisteredMedia } from './media/registry';

const SSE_BACKLOG = 16384;
const MAX_STREAMS = 16;
const ACCEPT_MP4 = /^(?:video\/mp4|video\/quicktime|application\/mp4|application\/octet-stream|binary\/octet-stream)\s*(?:;|$)/i;
const ACCEPT_ANY = /^(?:video\/[\w.+-]+|application\/octet-stream)\s*(?:;|$)/i;

export interface DesktopView {
  /** The player is open and polling. */
  active(): boolean;
  state(): RemoteStatus;
  epoch(): number;
  /** Milliseconds since the desktop sampled the state. */
  age(): number;
}

export interface ScreensHub {
  snapshot(device: Device | undefined, pendingCode?: string): ScreenSnapshot;
  openStream(device: Device, response: ServerResponse): void;
  /** Pushes a fresh snapshot to every connected receiver and refreshes prefetching. */
  publish(): void;
  report(device: Device, report: ReceiverReport): void;
  wantAudio(device: Device, enabled: boolean): void;
  /** True when a screen plays the sound (the desktop then mutes itself). */
  audioOnScreen(): boolean;
  audioOwner(): Device | undefined;
  /** Forgets everything about a revoked device (streams, grants, transfers). */
  forget(device: Device): void;
  /** Ends a session: closes streams of devices no longer valid. */
  closeAll(): void;
  /** The plan last used for a device, for diagnostics. */
  planOf(device: Device): { media: string; plan: PlaybackPlan } | undefined;
  connectedScreens(): number;
}

export function createScreensHub({
  devices,
  registry,
  cache,
  prefetcher,
  desktop,
  deliveries,
  onAudioChange,
  closeTransfers,
}: {
  devices: DeviceRegistry;
  registry: MediaRegistry;
  cache: MediaCache;
  prefetcher: Prefetcher;
  desktop: DesktopView;
  /** Deliveries the relay can serve, per platform. */
  deliveries(platformId: string): readonly MediaDelivery[];
  onAudioChange(): void;
  closeTransfers(deviceId: string): void;
}): ScreensHub {
  const streams = new Map<string, ServerResponse>();
  const plans = new Map<string, { media: string; signature: string; plan: PlaybackPlan }>();
  const audioRequests = new Map<string, number>();
  let seq = 0;
  let lastOwner: string | undefined;

  const screens = () => devices.list('screen');

  function signatureOf(device: Device, media: RegisteredMedia): string {
    const screen = device.screen;
    if (!screen) return '';
    const failed = screen.failures.get(media.id) ?? new Set<string>();
    // Throughput is deliberately not part of the signature: it only matters when a media is first planned.
    return [
      [...failed].sort().join(','),
      screen.quality,
      screen.television,
      screen.quality === 'auto' ? screen.controller.ceiling() : '',
      JSON.stringify(screen.capabilities.media),
      JSON.stringify(screen.learned),
      media.sources.map(source => source.id).join(','),
    ].join('|');
  }

  /** The plan of a media for a device, without memo. */
  function computePlan(device: Device, media: RegisteredMedia): PlaybackPlan {
    const screen = device.screen;
    if (!screen) return { strategy: 'unsupported', order: [], reason: 'no-sources' };
    const failed = screen.failures.get(media.id) ?? new Set<string>();
    const ceiling = screen.quality === 'auto' ? screen.controller.ceiling() : Number.POSITIVE_INFINITY;
    const link = screen.linkBitsPerSecond;
    const delivered = screen.throughput.value();
    const upstream = cache.stats().upstreamBitsPerSecond;
    const known = [link, delivered, upstream].filter(value => value > 0);
    return planPlayback({
      descriptor: { ...media.descriptor, variants: media.sources.map(source => ({ ...source.variant, id: source.id })) },
      receiver: screen.capabilities,
      mode: screen.quality,
      throughput: known.length ? Math.min(...known) : 0,
      failed,
      learned: screen.learned,
      ceiling,
      deliveries: deliveries(media.descriptor.platformId),
      television: screen.television,
    });
  }

  /** The plan of the media a device plays, kept stable while nothing relevant changes. */
  function planFor(device: Device, media: RegisteredMedia): PlaybackPlan {
    const signature = signatureOf(device, media);
    const previous = plans.get(device.id);
    if (previous && previous.media === media.id && previous.signature === signature) return previous.plan;
    const plan = computePlan(device, media);
    plans.set(device.id, { media: media.id, signature, plan });
    return plan;
  }

  function receiverSources(media: RegisteredMedia, plan: PlaybackPlan): ReceiverSource[] {
    return plan.order.flatMap(item => {
      const source = media.sources.find(entry => entry.id === item.variant.id);
      if (!source) return [];
      const side = shortSide(source.variant);
      return [
        {
          id: source.id,
          path: `/api/media/${media.id}/${source.id}`,
          container: source.variant.container,
          videoCodec: source.variant.videoCodec,
          width: source.variant.width ?? 0,
          height: source.variant.height ?? 0,
          bitrate: source.variant.bitrate ?? 0,
          label: side ? `${side}p` : source.variant.delivery === 'hls' ? 'HLS' : 'Original',
        },
      ];
    });
  }

  function owner(): Device | undefined {
    let best: Device | undefined;
    let bestAt = Number.NEGATIVE_INFINITY;
    for (const device of screens()) {
      const screen = device.screen;
      const requested = audioRequests.get(device.id);
      if (!screen?.audioWanted || requested === undefined || !devices.online(device)) continue;
      if (!screen.report?.audible) continue;
      if (requested > bestAt) {
        best = device;
        bestAt = requested;
      }
    }
    return best;
  }

  function route(device: Device, state: RemoteStatus): AudioRoute {
    if (state.muted) return 'off';
    const current = owner();
    if (!current) return 'desktop';
    return current.id === device.id ? 'here' : 'other';
  }

  function mediaFor(device: Device, media: DesktopMedia): ReceiverMediaState {
    const registered = registry.byKey(media.descriptor.key, desktop.epoch());
    if (!registered) return { unsupported: true, reason: 'no-sources' };
    const plan = planFor(device, registered);
    if (plan.strategy === 'unavailable') return { unavailable: true };
    if (plan.strategy !== 'direct') return { unsupported: true, reason: plan.reason };
    registry.grant(registered.id, device.id);
    const sources = receiverSources(registered, plan);
    const [first, ...rest] = sources;
    if (!first) return { unsupported: true, reason: 'no-sources' };
    const { descriptor: _descriptor, upcoming: _upcoming, ...details } = media;
    return {
      ...details,
      id: registered.id,
      url: first.path,
      fallbacks: rest.map(item => item.path),
      sources,
      reason: plan.reason,
    };
  }

  function playback(device: Device): ScreenPlayback | undefined {
    if (!desktop.active()) return undefined;
    const state = desktop.state();
    const media = state.media;
    return {
      paused: state.paused,
      muted: state.muted,
      rate: state.rate,
      volume: state.volume,
      age: desktop.age(),
      epoch: desktop.epoch(),
      seq,
      audio: route(device, state),
      quality: device.screen?.quality ?? 'auto',
      media: !media ? null : 'unavailable' in media ? { unavailable: true } : mediaFor(device, media),
    };
  }

  function snapshot(device: Device | undefined, pendingCode?: string): ScreenSnapshot {
    if (!device) return pendingCode ? { phase: 'pending', code: pendingCode } : { phase: 'expired' };
    const value = playback(device);
    const connected = {
      phase: 'connected' as const,
      v: ENGINE_PROTOCOL,
      // Relay monotonic clock (ms): receivers estimate their offset to it and the snapshot's transit time.
      now: Math.round(performance.now()),
      device: { id: device.id, name: device.name },
      audioWanted: device.screen?.audioWanted === true,
    };
    return value ? { ...connected, playback: value } : connected;
  }

  function write(device: Device, response: ServerResponse): void {
    if (response.writableLength >= SSE_BACKLOG) {
      // A stalled receiver must not make the relay buffer without bound; it reconnects and gets a full snapshot.
      response.destroy();
      return;
    }
    response.write(`data: ${JSON.stringify(snapshot(device))}\n\n`);
  }

  function prefetchTargets(): PrefetchTarget[] {
    const state = desktop.state();
    const media = state.media;
    if (!desktop.active() || !media || 'unavailable' in media) return [];
    const targets = new Map<string, PrefetchTarget>();
    for (const upcoming of media.upcoming) {
      const registered = registry.register(upcoming.descriptor, desktop.epoch());
      if (!registered || upcoming.descriptor.restrictions.cache !== 'session') continue;
      for (const device of screens()) {
        if (!devices.online(device)) continue;
        const plan = computePlan(device, registered);
        const first = plan.order[0];
        const source = first && registered.sources.find(item => item.id === first.variant.id);
        if (source?.variant.delivery !== 'progressive') continue;
        registry.grant(registered.id, device.id);
        targets.set(source.cacheKey, {
          cacheKey: source.cacheKey,
          url: source.url,
          cacheable: true,
          acceptType: source.variant.container === 'mp4' ? ACCEPT_MP4 : ACCEPT_ANY,
          priority: upcoming.role === 'next' ? 2 : 3,
          mp4: source.variant.container === 'mp4',
        });
      }
    }
    return [...targets.values()];
  }

  function checkAudio(): void {
    const current = owner()?.id;
    if (current !== lastOwner) {
      lastOwner = current;
      onAudioChange();
    }
  }

  return {
    snapshot,
    openStream(device, response) {
      const previous = streams.get(device.id);
      previous?.end();
      if (!previous && streams.size >= MAX_STREAMS) {
        response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS, 'Retry-After': '5' });
        response.end(JSON.stringify({ error: 'Too many screens.' }));
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        ...BASE_HEADERS,
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      // Reconnection delay hint for EventSource (the runtime adds its own backoff on errors).
      response.write('retry: 3000\n\n');
      streams.set(device.id, response);
      if (device.screen) {
        device.screen.streams++;
        device.screen.connection = 'sse';
      }
      const heartbeat = setInterval(() => {
        device.lastSeen = Date.now();
        write(device, response);
      }, 4000);
      heartbeat.unref();
      response.on('close', () => {
        clearInterval(heartbeat);
        if (device.screen) {
          device.screen.streams = Math.max(0, device.screen.streams - 1);
          if (!device.screen.streams) device.screen.connection = 'poll';
        }
        if (streams.get(device.id) === response) streams.delete(device.id);
        checkAudio();
      });
      write(device, response);
    },
    publish() {
      seq++;
      for (const [id, response] of streams) {
        const device = devices.get(id);
        if (!device) {
          response.end();
          streams.delete(id);
          continue;
        }
        write(device, response);
      }
      prefetcher.want(prefetchTargets());
      checkAudio();
    },
    report(device, report) {
      const screen = device.screen;
      if (!screen) return;
      const previous = screen.report;
      screen.report = report;
      screen.reportedAt = Date.now();
      const media = report.media ? registry.get(report.media) : undefined;
      const source = media?.sources.find(item => item.id === report.source);
      const plan = plans.get(device.id);
      if (report.event === 'started' && media && source) {
        const side = shortSide(source.variant);
        screen.current = {
          media: media.id,
          source: source.id,
          label: side ? `${side}p` : source.variant.delivery === 'hls' ? 'HLS' : 'Original',
          codec: source.variant.videoCodec,
          container: source.variant.container,
          reason: plan?.media === media.id ? plan.plan.reason : '',
        };
        // A frame was decoded: the receiver can play this kind of source.
        const probe = plan?.plan.order.find(item => item.variant.id === source.id)?.probe;
        if (probe && source.variant.codecSource !== 'unknown') screen.learned[probe] = 'confirmed';
        screen.lastError = '';
      }
      if (report.event === 'failed' && media && source) {
        const failed = screen.failures.get(media.id) ?? new Set<string>();
        failed.add(source.id);
        screen.failures.set(media.id, failed);
        if (screen.failures.size > 64) {
          const oldest = screen.failures.keys().next();
          if (!oldest.done) screen.failures.delete(oldest.value);
        }
        screen.fallbacks++;
        screen.lastError = report.error || 'internal';
        // Decoding failures say something about the format, not only about this file.
        const probe = plan?.plan.order.find(item => item.variant.id === source.id)?.probe;
        if (
          probe &&
          screen.learned[probe] !== 'confirmed' &&
          (report.error === 'decode' || report.error === 'unsupported') &&
          source.variant.codecSource !== 'unknown'
        ) {
          screen.learned[probe] = 'failed';
        }
      }
      if (report.state === 'error' && report.error) screen.lastError = report.error;
      // Quality feedback when a media ends or changes (one sample per media).
      if (previous?.media && previous.media !== report.media && previous.bufferingMs !== null) {
        const played = registry.get(previous.media)?.sources.find(item => item.id === previous.source);
        screen.controller.observe({
          side: played ? shortSide(played.variant) : 0,
          playingMs: previous.playingMs ?? 0,
          bufferingMs: previous.bufferingMs ?? 0,
          stalls: previous.stalls ?? 0,
          throughput: screen.linkBitsPerSecond || screen.throughput.value(),
          ...(previous.droppedFrames !== null && { droppedFrames: previous.droppedFrames }),
          ...(previous.decodedFrames !== null && { decodedFrames: previous.decodedFrames }),
        });
      }
      checkAudio();
      if (report.event !== 'none') this.publish();
    },
    wantAudio(device, enabled) {
      if (!device.screen) return;
      if (enabled) {
        // One screen at a time: asking here releases the others.
        for (const other of screens()) if (other.screen && other.id !== device.id) other.screen.audioWanted = false;
        audioRequests.clear();
        audioRequests.set(device.id, Date.now());
      } else audioRequests.delete(device.id);
      device.screen.audioWanted = enabled;
      checkAudio();
      this.publish();
    },
    audioOnScreen: () => Boolean(owner()),
    audioOwner: owner,
    forget(device) {
      streams.get(device.id)?.end();
      streams.delete(device.id);
      plans.delete(device.id);
      audioRequests.delete(device.id);
      registry.revokeReceiver(device.id);
      closeTransfers(device.id);
      checkAudio();
    },
    closeAll() {
      for (const [id, response] of streams) {
        if (!devices.get(id)) {
          response.end();
          streams.delete(id);
        }
      }
      plans.clear();
      checkAudio();
    },
    planOf(device) {
      const entry = plans.get(device.id);
      return entry ? { media: entry.media, plan: entry.plan } : undefined;
    },
    connectedScreens: () => screens().filter(device => devices.online(device)).length,
  };
}
