/**
 * Connection Doctor data: what the relay really knows about itself, the network and each device. Values the relay
 * does not know are `null` (interfaces show "unavailable"); nothing is estimated or invented. The export contains no
 * secret: no token, no pairing code, no media URL, no cookie.
 */
import os from 'node:os';
import { ENGINE_PROTOCOL } from '@scrollkit/protocol';
import type { DeviceRegistry } from './devices';
import type { CacheStats } from './media/cache';
import type { ScreensHub } from './screens';

export interface EnvironmentInfo {
  wsl?: boolean;
  wslMode?: string;
  windowsAddress?: string;
  firewallReady?: boolean;
}

const nullable = (value: number | null | undefined) => (value === null || value === undefined ? null : value);

export function buildDiagnostics({
  version,
  startedAt,
  lan,
  desktop,
  devices,
  screens,
  cache,
  prefetch,
  registry,
  transfers,
  persisted,
  environment,
}: {
  version: string;
  startedAt: number;
  lan: { status: string; urls: string[]; error: string };
  desktop: { active: boolean; epoch: number; lastPoll: number };
  devices: DeviceRegistry;
  screens: ScreensHub;
  cache: CacheStats;
  prefetch: { requested: number; tails: number };
  registry: number;
  transfers: number;
  persisted: boolean;
  environment: EnvironmentInfo;
}) {
  const now = Date.now();
  const memory = process.memoryUsage();
  const owner = screens.audioOwner();
  return {
    generatedAt: new Date(now).toISOString(),
    relay: {
      version,
      protocol: ENGINE_PROTOCOL,
      node: process.version,
      platform: `${process.platform} ${os.release()}`.slice(0, 80),
      uptimeSeconds: Math.round((now - startedAt) / 1000),
      memoryMB: Math.round(memory.rss / 1048576),
      lan: lan.status,
      lanError: lan.error || null,
      addresses: lan.urls,
      state: persisted ? 'persisted' : 'memory',
      wsl: environment.wsl ?? null,
      wslMode: environment.wslMode ?? null,
      windowsAddress: environment.windowsAddress ?? null,
      firewallReady: environment.firewallReady ?? null,
    },
    desktop: {
      active: desktop.active,
      epoch: desktop.epoch,
      lastPollSecondsAgo: desktop.lastPoll ? Math.round((now - desktop.lastPoll) / 100) / 10 : null,
      audio: owner ? 'screen' : 'desktop',
    },
    media: {
      registered: registry,
      transfers,
      cacheMB: Math.round((cache.bytes / 1048576) * 10) / 10,
      cacheHits: cache.hits,
      cacheMisses: cache.misses,
      sharedWaits: cache.sharedWaits,
      upstreamRequests: cache.upstreamRequests,
      upstreamMB: Math.round((cache.upstreamBytes / 1048576) * 10) / 10,
      upstreamMbps: cache.upstreamBitsPerSecond ? Math.round(cache.upstreamBitsPerSecond / 100000) / 10 : null,
      prefetchRequests: prefetch.requested,
      prefetchTails: prefetch.tails,
      prefetchedMB: Math.round((cache.prefetchedBytes / 1048576) * 10) / 10,
      prefetchUsedMB: Math.round((cache.prefetchUsedBytes / 1048576) * 10) / 10,
      evictions: cache.evictions,
      preemptions: cache.preemptions,
      upstreamErrors: cache.errors,
    },
    devices: devices.list().map(device => {
      const screen = device.screen;
      const report = screen?.report;
      const plan = screen ? screens.planOf(device) : undefined;
      return {
        id: device.id,
        role: device.role,
        number: device.number,
        name: device.name,
        browser: device.browser || null,
        online: devices.online(device),
        remembered: device.remembered,
        lastSeenSecondsAgo: device.lastSeen ? Math.round((now - device.lastSeen) / 1000) : null,
        expiresInMinutes: Math.round((device.expiresAt - now) / 60000),
        ...(screen && {
          screen: {
            runtime: screen.capabilities.runtime,
            protocol: screen.capabilities.protocol,
            connection: screen.connection,
            display: screen.capabilities.display.width
              ? `${screen.capabilities.display.width}×${screen.capabilities.display.height} @${screen.capabilities.display.pixelRatio || 1}x`
              : null,
            formats: screen.capabilities.media,
            learned: screen.learned,
            mse: screen.capabilities.mse,
            playbackRate: screen.capabilities.playbackRate,
            autoplay: screen.capabilities.autoplay,
            transport: screen.capabilities.transport,
            quality: screen.quality,
            ceiling: Number.isFinite(screen.controller.ceiling()) ? screen.controller.ceiling() : null,
            plan: plan
              ? {
                  strategy: plan.plan.strategy,
                  reason: plan.plan.reason,
                  order: plan.plan.order.map(item => ({
                    label:
                      item.variant.width && item.variant.height
                        ? `${Math.min(item.variant.width, item.variant.height)}p`
                        : 'Original',
                    codec: item.variant.videoCodec,
                    container: item.variant.container,
                    compatibility: item.compatibility,
                  })),
                }
              : null,
            current: screen.current
              ? {
                  label: screen.current.label,
                  codec: screen.current.codec,
                  container: screen.current.container,
                  reason: screen.current.reason,
                }
              : null,
            state: report?.state ?? null,
            startupMs: nullable(report?.startupMs),
            bufferingMs: nullable(report?.bufferingMs),
            stalls: nullable(report?.stalls),
            hardSeeks: nullable(report?.hardSeeks),
            driftMs: nullable(report?.driftMs),
            rttMs: nullable(report?.rttMs),
            droppedFrames: nullable(report?.droppedFrames),
            decodedFrames: nullable(report?.decodedFrames),
            videoSize: report?.videoWidth && report.videoHeight ? `${report.videoWidth}×${report.videoHeight}` : null,
            deliveredMbps: screen.throughput.samples() ? Math.round(screen.throughput.value() / 100000) / 10 : null,
            linkMbps: screen.linkBitsPerSecond ? Math.round(screen.linkBitsPerSecond / 100000) / 10 : null,
            cacheHits: screen.cacheHits,
            cacheMisses: screen.cacheMisses,
            fallbacks: screen.fallbacks,
            lastError: screen.lastError || null,
            audio: owner?.id === device.id ? 'here' : screen.audioWanted ? 'requested' : 'off',
            audible: report?.audible ?? null,
          },
        }),
      };
    }),
  };
}
