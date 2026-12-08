/**
 * The local relay between the desktop player (extension), phones (remote controllers) and screens (receivers).
 *
 * Security model:
 * - listens on 127.0.0.1 only, unless started with `--lan` (then private IPv4 peers only);
 * - every request must carry an expected Host header (DNS rebinding protection) and fits a per-address budget;
 * - desktop routes require a loopback peer, `X-ScrollKit-Desktop: 1`, an extension or absent Origin AND a desktop
 *   key issued by this relay (see desktop-auth.ts);
 * - phones pair with a 6-digit code (rotated after use and every 10 minutes, 5 failures per minute per address,
 *   30 overall) and get an HttpOnly SameSite=Strict session cookie (4 h);
 * - screens pair with a code shown on the screen, approved by a phone or the desktop; they only read their own
 *   snapshots and the media they were granted, through opaque ids (no URL ever reaches a receiver);
 * - POST bodies must be JSON (no CORS preflight is ever answered) and same-origin when an Origin is sent;
 * - the relay only fetches media allowed by each platform's delivery policy, from public addresses (upstream.ts).
 * No platform credential ever reaches the relay: the desktop browser keeps its sessions.
 */
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { xDelivery } from '@scrollkit/adapter-x/delivery';
import type { MediaDelivery, PlatformDelivery } from '@scrollkit/platform-sdk';
import {
  COALESCED_COMMANDS,
  DESKTOP_HEADER,
  isDiscoveryCommand,
  isRequestId,
  qualityMode,
  RELAY_INSTANCE_HEADER,
  type RemoteCommand,
  type RemoteStatus,
  receiverCapabilities,
  receiverReport,
  remoteCommand,
  remoteStatus,
} from '@scrollkit/protocol';
import { MEDIA_TICKET_HEADER, type MediaTrace } from '@scrollkit/protocol/media-ticket';
import { type AssetTable, contentSecurityPolicy, loadAssets, SOURCE_ARCHIVE_ROUTE } from './assets';
import { createDesktopAuth, DESKTOP_KEY_HEADER } from './desktop-auth';
import { createDeviceRegistry, type Device, deviceName } from './devices';
import { buildDiagnostics, type EnvironmentInfo } from './diagnostics';
import { BASE_HEADERS, cookie, readJSON, reply } from './http';
import { createRateLimiter } from './limits';
import { createMediaCache } from './media/cache';
import { MEDIA_ROUTE, serveMedia } from './media/delivery';
import { createPrefetcher } from './media/prefetch';
import { createMediaRegistry, type RegisteredMedia } from './media/registry';
import { createMediaTickets } from './media/tickets';
import { createGuardedFetch, type FetchMedia } from './media/upstream';
import { hostAddresses, LOOPBACK_ADDRESSES, localIPv4 } from './network';
import { createPairingLimiter } from './pairing-limiter';
import { createScreensHub } from './screens';
import { memoryStore, type RelayStore } from './store';
import { browserLabel, isTelevision } from './user-agent';

export type { FetchMedia } from './media/upstream';

const COOKIE = 'scrollkit-remote';
const SCREEN_COOKIE = 'scrollkit-screen';
/** The desktop counts as active while it polled within this delay. */
const ACTIVE_FOR = 9000;
const MAX_QUEUED_COMMANDS = 12;
/** Commands older than this are dropped instead of being replayed late. */
const COMMAND_TTL = 2500;
const CODE_LIFETIME = 10 * 60 * 1000;
/** Idempotency keys of non-idempotent phone commands are remembered this long. */
const REQUEST_MEMORY = 2 * 60 * 1000;
const PROBE_BYTES = 256 * 1024;
const PROBE_INTERVAL = 4000;
/** Deliveries the relay can proxy today; HLS and DASH are extension points (docs/MEDIA-ENGINE.md). */
const RELAY_DELIVERIES: readonly MediaDelivery[] = ['progressive'];

declare const __SCROLLKIT_VERSION__: string | undefined;
const VERSION = typeof __SCROLLKIT_VERSION__ === 'string' ? __SCROLLKIT_VERSION__ : 'dev';

export interface RemoteServerOptions {
  /** Accept private IPv4 peers (phones, screens) in addition to loopback. */
  lan?: boolean;
  /** Fixed pairing code (tests only): it never rotates. */
  fixedCode?: string;
  /** Host addresses phones may use; defaults to this machine's private IPv4 addresses. */
  allowedAddresses?: () => string[];
  /** Upstream fetch for media (tests inject a fake; the default refuses non-public addresses). */
  fetchMedia?: FetchMedia;
  /** Platforms whose media the relay may fetch. */
  platforms?: readonly PlatformDelivery[];
  /** Static pages, loaded from `public/` next to the server by default. */
  assets?: AssetTable;
  /** Started by a double-click launcher (the popup can then offer to start it again). */
  launcher?: boolean;
  /** Folder of the launcher, shown by the popup the next time the relay is not running. */
  folder?: string;
  /** Persistent state (desktop keys, remembered screens); in memory by default. */
  store?: RelayStore;
  /** Shows a desktop approval code to the person at the computer (the CLI prints it). */
  onApprovalCode?: (code: string) => void;
  /** Network facts for diagnostics (platform, WSL mode, firewall), filled by the CLI. */
  environment?: () => EnvironmentInfo;
  /** Memory budget of the media cache, in bytes. */
  cacheBytes?: number;
  /**
   * Optional HTTPS with a certificate the person's devices already trust (PEM). Session cookies are then `Secure`.
   * Without it the relay speaks plain HTTP on the local network (see docs/SECURITY-AUDIT.md).
   */
  tls?: { cert: string | Buffer; key: string | Buffer };
}

/** Local-network access: not requested, being verified, verified (addresses published) or failed. */
export type LanStatus = 'off' | 'checking' | 'ready' | 'unavailable';

export interface RemoteServer {
  server: http.Server;
  /** HTTPS listener for the local network (only with the `tls` option); the CLI listens on port 4782. */
  secureServer?: https.Server;
  /** Random id of this process, echoed in `X-ScrollKit-Relay` (LAN reachability probe). */
  instance: string;
  /** Pairing code and the candidate LAN addresses (not verified yet). */
  info(): { code: string; urls: string[] };
  /** Publishes the result of the LAN check: only verified addresses are shown to the desktop. */
  setLan(status: LanStatus, urls?: string[], error?: string): void;
}

interface QueuedCommand {
  command: RemoteCommand;
  at: number;
}

const newCode = () => String(randomInt(100000, 1000000));
/** Short content revision (FNV-1a, base 36): equal texts give equal revisions. */
function revision(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Port the server listens on (0 before `listen`). */
function portOf(server: http.Server): number {
  const address = server.address();
  return address && typeof address === 'object' ? address.port : 0;
}
const defaultAssets = () => loadAssets(fileURLToPath(new URL('public', import.meta.url)));
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

export function createRemoteServer({
  lan = false,
  fixedCode,
  allowedAddresses = hostAddresses,
  fetchMedia,
  platforms = [xDelivery],
  assets = defaultAssets(),
  launcher = false,
  folder = '',
  store = memoryStore(),
  onApprovalCode = () => {},
  environment = () => ({}),
  cacheBytes,
  tls,
}: RemoteServerOptions = {}): RemoteServer {
  const startedAt = Date.now();
  let lanStatus: LanStatus = lan ? 'checking' : 'off';
  let lanUrls: string[] = [];
  let lanError = '';
  let code = fixedCode ?? newCode();
  let codeIssued = Date.now();
  const instance = randomBytes(12).toString('hex');
  let lastPoll = 0;
  let epoch = 1;
  let state: RemoteStatus = remoteStatus();
  /** Revisions of the heavy parts of the state, computed once per desktop report (see phoneState). */
  let revisions = { lists: '0', comments: '0' };
  let waiting: { response: ServerResponse; timer: ReturnType<typeof setTimeout> } | undefined;
  let commands: QueuedCommand[] = [];
  const commentReaders = new Set<string>();
  const requestIds = new Map<string, { id: string; at: number }>();
  const pairing = createPairingLimiter();
  const screenApprovals = createPairingLimiter({ perAddress: 10, overall: 40 });
  const limiter = createRateLimiter();
  const devices = createDeviceRegistry({ store });
  const desktopAuth = createDesktopAuth({ store, onApprovalCode });
  const upstream = fetchMedia ?? createGuardedFetch();
  const policies = new Map(platforms.map(platform => [platform.platformId, platform]));
  const registry = createMediaRegistry({ platforms });
  const mediaTickets = createMediaTickets();
  const cache = createMediaCache({ fetchMedia: upstream, ...(cacheBytes && { budgetBytes: cacheBytes }) });
  const prefetcher = createPrefetcher(cache);
  const transfers = new Map<ServerResponse, { device: string; media: string }>();
  const mediaTraces = new Map<string, MediaTrace & { at: number }>();

  const isActive = (now = Date.now()) => now - lastPoll < ACTIVE_FOR && state.ready;
  /** LAN addresses, re-read every few seconds: a computer that changes network keeps accepting its new address. */
  let addressCache: { at: number; list: string[] } = { at: Number.NEGATIVE_INFINITY, list: [] };
  const lanAddresses = (): string[] => {
    if (Date.now() - addressCache.at > 5000) addressCache = { at: Date.now(), list: allowedAddresses() };
    return addressCache.list;
  };
  /** HTTPS listener for the local network, when the person provided a certificate (same handler, same checks). */
  let secureServer: https.Server | undefined;

  function closeTransfers(filter: (entry: { device: string; media: string }) => boolean): void {
    for (const [response, entry] of transfers) if (filter(entry)) response.destroy();
  }

  const screens = createScreensHub({
    devices,
    registry,
    cache,
    prefetcher,
    desktop: {
      active: () => isActive(),
      state: () => state,
      epoch: () => epoch,
      age: () => Math.max(0, Date.now() - lastPoll),
    },
    deliveries: platformId => (policies.get(platformId)?.deliveries ?? []).filter(item => RELAY_DELIVERIES.includes(item)),
    onAudioChange: () => sendCommands(),
    closeTransfers: device => closeTransfers(entry => entry.device === device),
  });

  /** Phones whose pairing session has not expired. */
  const pairedPhones = () => devices.list('phone').length;

  /**
   * The state a phone sees. `known` holds the revisions the phone already has: history and "Up next" (and the
   * replies) are left out while they did not change, so a phone polling every 1.2 s mostly receives a few hundred
   * bytes.
   */
  function setState(next: RemoteStatus): void {
    state = next;
    revisions = {
      lists: revision(JSON.stringify([state.history, state.upNext])),
      comments: revision(JSON.stringify(state.comments)),
    };
  }

  function phoneState(device: Device, known?: URLSearchParams) {
    const { media: _media, comments, history, upNext, ...controls } = state;
    const reading = commentReaders.has(device.id);
    const keepLists = known?.get('lists') === revisions.lists;
    const keepComments = reading && known?.get('comments') === revisions.comments;
    return {
      state: {
        ...controls,
        ...(!keepLists && { history, upNext }),
        comments: reading && !keepComments ? comments : null,
        screenConnected: screens.connectedScreens() > 0,
        age: lastPoll ? Math.max(0, Date.now() - lastPoll) : 0,
      },
      revisions,
      kept: { lists: keepLists, comments: keepComments },
    };
  }

  // With TLS, the local network uses the HTTPS port; plain HTTP stays on loopback for the extension.
  const urls = (port: number) =>
    (lan ? lanAddresses() : []).map(address =>
      secureServer ? `https://${address}:${portOf(secureServer)}/` : `http://${address}:${port}/`,
    );

  function sendCommands(): void {
    if (!waiting) return;
    const { response, timer } = waiting;
    waiting = undefined;
    clearTimeout(timer);
    reply(response, 200, {
      screenConnected: screens.connectedScreens() > 0,
      screenAudio: screens.audioOnScreen(),
      commands: commands
        .splice(0)
        .filter(item => Date.now() - item.at < COMMAND_TTL)
        .map(item => item.command),
    });
  }

  /** Ends the desktop session: media ids, grants, caches and prefetches of the epoch disappear. */
  function endEpoch(): void {
    const removed = registry.endEpoch(epoch);
    const ids = new Set(removed.map(item => item.id));
    closeTransfers(entry => ids.has(entry.media));
    prefetcher.stop();
    cache.clear();
    epoch++;
  }

  function disconnect(rotate = false): void {
    lastPoll = 0;
    setState(remoteStatus());
    commands = [];
    commentReaders.clear();
    endEpoch();
    if (rotate) {
      for (const device of devices.revokeAll()) screens.forget(device);
      code = fixedCode ?? newCode();
      codeIssued = Date.now();
    }
    sendCommands();
    screens.publish();
    screens.closeAll();
  }

  function rotateCode(): void {
    if (fixedCode) return;
    code = newCode();
    codeIssued = Date.now();
  }

  function revoke(device: Device): void {
    devices.revoke(device.id);
    commentReaders.delete(device.id);
    screens.forget(device);
    screens.publish();
  }

  /** Device management shared by phones and the desktop. */
  async function manage(action: string, body: Record<string, unknown>): Promise<{ status: number; data: unknown }> {
    const target = typeof body.id === 'string' ? devices.get(body.id) : undefined;
    switch (action) {
      case 'rename': {
        const name = deviceName(body.name);
        if (!target || name === null || !devices.rename(target.id, name))
          return { status: 400, data: { error: 'Nom invalide.' } };
        screens.publish();
        return { status: 200, data: { ok: true } };
      }
      case 'revoke':
        if (!target) return { status: 404, data: { error: 'Appareil introuvable.' } };
        revoke(target);
        return { status: 200, data: { ok: true } };
      case 'revoke-all': {
        const role = body.role === 'phone' || body.role === 'screen' ? body.role : 'screen';
        for (const device of devices.revokeAll(role)) {
          commentReaders.delete(device.id);
          screens.forget(device);
        }
        screens.publish();
        return { status: 200, data: { ok: true } };
      }
      case 'remember':
        if (!target || typeof body.remember !== 'boolean' || !devices.remember(target.id, body.remember)) {
          return { status: 400, data: { error: 'Appareil introuvable.' } };
        }
        return { status: 200, data: { ok: true } };
      case 'quality': {
        const mode = qualityMode(body.mode);
        const list = target ? [target] : devices.list('screen');
        for (const device of list) if (device.screen) device.screen.quality = mode;
        screens.publish();
        return { status: 200, data: { ok: true } };
      }
      case 'audio': {
        // `id` of a screen moves the sound there; anything else brings it back to the desktop.
        if (target?.screen) screens.wantAudio(target, true);
        else for (const device of devices.list('screen')) screens.wantAudio(device, false);
        sendCommands();
        return { status: 200, data: { ok: true } };
      }
      default:
        return { status: 404, data: { error: 'Action inconnue.' } };
    }
  }

  function deviceList() {
    const owner = screens.audioOwner();
    return devices.list().map(device => {
      const screen = device.screen;
      const report = screen?.report;
      return {
        id: device.id,
        role: device.role,
        number: device.number,
        name: device.name,
        browser: device.browser || screen?.capabilities.browser || '',
        online: devices.online(device),
        remembered: device.remembered,
        expiresAt: device.expiresAt,
        ...(screen && {
          state: report?.state ?? 'idle',
          quality: screen.quality,
          audio: owner?.id === device.id ? 'here' : screen.audioWanted ? 'requested' : 'off',
          label: screen.current?.label ?? '',
          error: screen.lastError,
        }),
      };
    });
  }

  function diagnostics() {
    return buildDiagnostics({
      version: VERSION,
      startedAt,
      lan: { status: lanStatus, urls: lanStatus === 'ready' ? lanUrls : [], error: lanError },
      desktop: { active: isActive(), epoch, lastPoll },
      devices,
      screens,
      cache: cache.stats(),
      prefetch: prefetcher.stats(),
      registry: registry.size(),
      transfers: transfers.size,
      persisted: Boolean(store.location),
      environment: environment(),
    });
  }

  function desktopAllowed(request: IncomingMessage, host: string): boolean {
    const peer = request.socket.remoteAddress ?? '';
    const origin = request.headers.origin;
    return (
      LOOPBACK_ADDRESSES.has(peer) &&
      ['localhost', '127.0.0.1'].includes(host) &&
      request.headers[DESKTOP_HEADER.toLowerCase()] === '1' &&
      (!origin || /^chrome-extension:\/\/[a-p]{32}$/.test(origin))
    );
  }

  async function desktop(request: IncomingMessage, response: ServerResponse, pathname: string, host: string) {
    if (!desktopAllowed(request, host)) return reply(response, 403, { error: 'Accès bureau uniquement.' });
    if (pathname === '/api/desktop/claim') {
      if (request.method !== 'POST') return reply(response, 405, { error: 'Méthode invalide.' });
      const body = record(await readJSON(request));
      if (!body) return reply(response, 400, { error: 'Requête invalide.' });
      const result = desktopAuth.claim(body.approval);
      if ('key' in result) return reply(response, 200, { key: result.key });
      return reply(response, result.reason === 'rate-limited' ? 429 : 409, { approval: result.reason });
    }
    if (!desktopAuth.verify(request.headers[DESKTOP_KEY_HEADER])) {
      return reply(response, 401, { error: 'Clé ScrollKit inconnue.', claim: desktopAuth.unbound() ? 'open' : 'approval' });
    }
    if (!fixedCode && Date.now() - codeIssued > CODE_LIFETIME) rotateCode();
    if (pathname === '/api/desktop/info' && request.method === 'GET')
      return reply(response, 200, {
        code,
        urls: lanStatus === 'ready' ? lanUrls : [],
        lan: lanStatus,
        ...(lanError && { lanError }),
        launcher,
        ...(folder && { folder }),
        active: isActive(),
        phones: pairedPhones(),
        screen: screens.connectedScreens() > 0,
        devices: deviceList(),
      });
    if (pathname === '/api/desktop/diagnostics' && request.method === 'GET') return reply(response, 200, diagnostics());
    if (request.method !== 'POST') return reply(response, 405, { error: 'Méthode invalide.' });
    const body = record(await readJSON(request, pathname === '/api/desktop/poll' ? 120000 : 5500));
    if (!body) return reply(response, 400, { error: 'Requête invalide.' });
    if (pathname === '/api/desktop/poll') {
      const wasActive = isActive();
      setState(remoteStatus(body.state));
      if (!wasActive && lastPoll) endEpoch();
      lastPoll = Date.now();
      const media = state.media;
      if (media && !('unavailable' in media)) registry.register(media.descriptor, epoch);
      screens.publish();
      sendCommands();
      // Long poll: answer as soon as a command arrives, or after a short delay (faster with a screen).
      waiting = { response, timer: setTimeout(sendCommands, screens.connectedScreens() ? 620 : 2400) };
      response.on('close', () => {
        if (waiting?.response !== response) return;
        clearTimeout(waiting.timer);
        waiting = undefined;
      });
      if (commands.length) sendCommands();
      return;
    }
    if (pathname === '/api/desktop/wake') {
      if (screens.connectedScreens()) sendCommands();
      return reply(response, 200, {});
    }
    if (pathname === '/api/desktop/stop' || pathname === '/api/desktop/disconnect') {
      disconnect(pathname.endsWith('/disconnect'));
      return reply(response, 200, {});
    }
    if (pathname === '/api/desktop/screens/approve') {
      if (screenApprovals.blocked('desktop'))
        return reply(response, 429, { error: 'Trop de tentatives. Réessaie dans une minute.' });
      const device = devices.approveScreen(body.code, { remember: body.remember === true });
      if (!device) {
        screenApprovals.fail('desktop');
        return reply(response, 404, { error: 'Code écran incorrect ou expiré.' });
      }
      screens.publish();
      sendCommands();
      return reply(response, 200, { connected: true, id: device.id });
    }
    const managed = pathname.match(/^\/api\/desktop\/devices\/([\w-]+)$/);
    if (managed?.[1]) {
      const result = await manage(managed[1], body);
      return reply(response, result.status, result.data);
    }
    return reply(response, 404, { error: 'Page introuvable.' });
  }

  async function command(response: ServerResponse, request: IncomingMessage, phone: Device, now: number) {
    if (!isActive(now)) return reply(response, 409, { error: 'Ouvre le lecteur ScrollKit sur ton ordinateur.' });
    const input = record(await readJSON(request));
    const requestId = isRequestId(input?.requestId) ? input.requestId : undefined;
    for (const [key, entry] of requestIds) if (now - entry.at > REQUEST_MEMORY) requestIds.delete(key);
    // A retried non-idempotent command (post action, discovery) is acknowledged again, never queued twice.
    const remembered = requestId ? requestIds.get(`${phone.id}:${requestId}`) : undefined;
    if (remembered) return reply(response, 200, { received: true, id: remembered.id, duplicate: true });
    const { requestId: _requestId, ...commandInput } = input ?? {};
    const parsed =
      typeof commandInput.command === 'string'
        ? (remoteCommand(commandInput.command) ?? remoteCommand({ ...commandInput, id: randomBytes(8).toString('hex') }))
        : null;
    if (!parsed) return reply(response, 400, { error: 'Commande ou sujet invalide.' });
    const name = typeof parsed === 'string' ? parsed : parsed.command;
    const discovery = isDiscoveryCommand(parsed);
    if (!discovery && name !== 'phone-replies' && !state.playable)
      return reply(response, 409, { error: 'Aucune vidéo en cours.' });
    if (typeof parsed === 'object' && parsed.command === 'post-action' && parsed.postId !== state.post?.id) {
      return reply(response, 409, { error: 'La vidéo a changé. Réessaie sur le post affiché.' });
    }
    if (parsed === 'phone-replies-more' && !commentReaders.has(phone.id))
      return reply(response, 403, { error: 'Ouvre les commentaires.' });
    const queued = (item: QueuedCommand) => (typeof item.command === 'string' ? item.command : item.command.command);
    // A new discovery replaces a pending one; adjustments keep only their latest value.
    if (discovery) commands = commands.filter(item => !isDiscoveryCommand(item.command));
    if (COALESCED_COMMANDS.has(name)) commands = commands.filter(item => queued(item) !== name);
    if (commands.length >= MAX_QUEUED_COMMANDS) return reply(response, 429, { error: 'Le lecteur traite encore tes commandes.' });
    let queuedCommand: RemoteCommand = parsed;
    if (typeof parsed === 'object' && parsed.command === 'phone-replies') {
      for (const reader of commentReaders) if (!devices.get(reader)) commentReaders.delete(reader);
      if (parsed.open) commentReaders.add(phone.id);
      else commentReaders.delete(phone.id);
      // The player keeps comments loaded while at least one phone reads them.
      queuedCommand = { command: 'phone-replies', open: commentReaders.size > 0 };
    }
    commands.push({ command: queuedCommand, at: now });
    const id = typeof parsed === 'object' && 'id' in parsed ? parsed.id : undefined;
    if (requestId && id) {
      requestIds.set(`${phone.id}:${requestId}`, { id, at: now });
      if (requestIds.size > 256) {
        const oldest = requestIds.keys().next();
        if (!oldest.done) requestIds.delete(oldest.value);
      }
    }
    sendCommands();
    return reply(response, 200, { received: true, ...(id && { id }) });
  }

  function trackTransfer(media: RegisteredMedia, device: string, response: ServerResponse): () => void {
    transfers.set(response, { device, media: media.id });
    return () => transfers.delete(response);
  }

  async function screenRoutes(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
    token: string | undefined,
    now: number,
    secure: string,
  ): Promise<void> {
    const device = devices.authenticate(token, 'screen');
    if (
      device?.screen &&
      (pathname === '/api/screen/request' || pathname === '/api/screen/status' || pathname === '/api/screen/hello')
    ) {
      const ua = request.headers['user-agent'];
      device.screen.television = isTelevision(ua);
      device.browser = browserLabel(ua) || device.screen.capabilities.browser;
    }
    if (pathname === '/api/screen/request' && request.method === 'POST') {
      if (!(await readJSON(request))) return reply(response, 400, { error: 'Requête invalide.' });
      if (device) return reply(response, 200, screens.snapshot(device));
      const pending = devices.requestScreen(token);
      return reply(
        response,
        200,
        { phase: 'pending', code: pending.code },
        {
          'Set-Cookie': `${SCREEN_COOKIE}=${pending.token}; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=${30 * 24 * 3600}${secure}`,
        },
      );
    }
    if (pathname === '/api/screen/status' && request.method === 'GET') {
      if (device?.screen && !device.screen.streams) device.screen.connection = 'poll';
      return reply(response, 200, screens.snapshot(device, devices.pendingCode(token)));
    }
    if (!device) return reply(response, 403, { error: 'Écran non associé.' });
    if (pathname === '/api/screen/events' && request.method === 'GET') return screens.openStream(device, response);
    if (pathname === '/api/screen/probe' && request.method === 'GET') {
      if (device.screen && now - device.screen.probedAt < PROBE_INTERVAL) {
        return reply(response, 429, { error: 'Trop de mesures.' }, { 'Retry-After': '4' });
      }
      if (device.screen) device.screen.probedAt = now;
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(PROBE_BYTES),
        ...BASE_HEADERS,
      });
      return void response.end(randomBytes(PROBE_BYTES));
    }
    if (request.method !== 'POST') return reply(response, 404, { error: 'Page introuvable.' });
    const body = record(await readJSON(request, 6000));
    if (!body) return reply(response, 400, { error: 'Requête invalide.' });
    const screen = device.screen;
    if (!screen) return reply(response, 403, { error: 'Écran non associé.' });
    if (pathname === '/api/screen/hello') {
      screen.capabilities = receiverCapabilities(body.capabilities);
      if (!device.browser) device.browser = screen.capabilities.browser;
      screens.publish();
      return reply(response, 200, screens.snapshot(device));
    }
    if (pathname === '/api/screen/report') {
      const report = receiverReport(body);
      if (!report) return reply(response, 400, { error: 'Requête invalide.' });
      const link = typeof body.linkBitsPerSecond === 'number' ? body.linkBitsPerSecond : 0;
      if (Number.isFinite(link) && link > 0 && link < 1e11) screen.linkBitsPerSecond = Math.round(link);
      screens.report(device, report);
      sendCommands();
      return reply(response, 200, {});
    }
    if (pathname === '/api/screen/audio') {
      if (typeof body.enabled !== 'boolean') return reply(response, 400, { error: 'Requête invalide.' });
      screens.wantAudio(device, body.enabled);
      sendCommands();
      return reply(response, 200, {});
    }
    return reply(response, 404, { error: 'Page introuvable.' });
  }

  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    const encrypted = 'encrypted' in request.socket && request.socket.encrypted === true;
    const scheme = encrypted ? 'https' : 'http';
    const secure = encrypted ? '; Secure' : '';
    const host = request.headers.host?.split(':')[0];
    const expected = new Set(['localhost', '127.0.0.1', ...(lan ? lanAddresses() : [])]);
    if (!host || !expected.has(host)) return reply(response, 403, { error: 'Adresse locale invalide.' });
    const peer = request.socket.remoteAddress ?? '';
    if (!LOOPBACK_ADDRESSES.has(peer) && (!lan || !localIPv4(peer))) {
      return reply(response, 403, { error: 'Réseau local uniquement.' });
    }
    // In HTTPS mode, devices of the local network must use HTTPS (cookies are then Secure).
    if (secureServer && !encrypted && !LOOPBACK_ADDRESSES.has(peer)) return reply(response, 403, { error: 'HTTPS requis.' });
    // Budget per LAN device; loopback (this computer: the extension, a local screen window) is not limited.
    if (!LOOPBACK_ADDRESSES.has(peer) && !limiter.take(peer)) {
      return reply(response, 429, { error: 'Trop de requêtes.' }, { 'Retry-After': '1' });
    }
    const url = new URL(request.url ?? '/', `http://${host}`);
    const { pathname } = url;
    const now = Date.now();

    if (pathname.startsWith('/api/desktop/')) return desktop(request, response, pathname, host);

    const asset = request.method === 'GET' || request.method === 'HEAD' ? assets.get(pathname) : undefined;
    if (asset) {
      response.writeHead(200, {
        'Content-Type': asset.type,
        ...BASE_HEADERS,
        'Content-Security-Policy': contentSecurityPolicy(pathname),
        ...(pathname === SOURCE_ARCHIVE_ROUTE && { 'Content-Disposition': 'attachment; filename="scrollkit-source.zip"' }),
        ...(asset.type.startsWith('text/html') &&
          assets.has(SOURCE_ARCHIVE_ROUTE) && {
            Link: `<${SOURCE_ARCHIVE_ROUTE}>; rel="alternate"; type="application/zip"; title="Corresponding source"`,
          }),
      });
      return response.end(request.method === 'HEAD' ? undefined : asset.data);
    }

    const origin = request.headers.origin;
    if (
      origin &&
      origin !== `${scheme}://${request.headers.host}` &&
      (request.method === 'POST' || pathname === '/api/screen/events')
    ) {
      return reply(response, 403, { error: 'Origine invalide.' });
    }

    const screenToken = cookie(request, SCREEN_COOKIE);
    const media = pathname.match(MEDIA_ROUTE);
    if (media?.[1] && media[2]) {
      const [, mediaId, sourceId] = media;
      const relayOrigin = `${scheme}://${request.headers.host}`;
      const audience = `${peer}\0${scheme}://${host}`;
      const wantsTicket = request.method === 'HEAD' && request.headers['x-scrollkit-media-ticket'] === '1';
      const suppliedTicket = url.searchParams.get('play');
      const activeMedia =
        (wantsTicket || suppliedTicket || request.method === 'GET') &&
        (!origin || origin === relayOrigin) &&
        isActive(now) &&
        state.media &&
        'descriptor' in state.media &&
        registry.byKey(state.media.descriptor.key, epoch);
      const active = Boolean(activeMedia && activeMedia.id === mediaId);
      const paired = devices.authenticate(screenToken, 'screen');
      const ticket = active && suppliedTicket ? mediaTickets.receiver(suppliedTicket, mediaId, sourceId, audience) : undefined;
      const ticketDevice = ticket ? devices.get(ticket) : undefined;
      const retry = ticketDevice?.screen && ticketDevice.expiresAt > now && (!screenToken || paired?.id === ticketDevice.id);
      const receiver = paired?.id ?? (retry ? ticketDevice.id : undefined);
      const issueTicket = active && paired && wantsTicket;
      const traceKey = `${audience}\0${mediaId}\0${sourceId}`;
      let trace: (MediaTrace & { at: number }) | undefined;
      if (activeMedia && active && request.method === 'GET' && activeMedia.sources.some(source => source.id === sourceId)) {
        const entry = {
          at: now,
          phase: 'waiting',
          status: 0,
          bytes: 0,
          length: -1,
          reason: receiver ? '' : suppliedTicket ? 'ticket-refused' : screenToken ? 'cookie-refused' : 'cookie-missing',
        };
        const key = `${traceKey}\0${suppliedTicket ? 'ticket' : 'direct'}\0${receiver ?? ''}`;
        mediaTraces.delete(key);
        mediaTraces.set(key, entry);
        const oldest = mediaTraces.keys().next();
        if (mediaTraces.size > 256 && !oldest.done) mediaTraces.delete(oldest.value);
        trace = entry;
        const finish = () => {
          entry.phase = response.writableFinished ? 'finished' : 'closed';
          entry.status = response.headersSent ? response.statusCode : 0;
          entry.at = Date.now();
        };
        response.once('finish', finish);
        response.once('close', () => {
          if (!response.writableFinished) finish();
        });
      }
      return serveMedia(request, response, mediaId, sourceId, {
        registry,
        cache,
        receiver: () => receiver,
        ...(issueTicket && {
          ticket: () => ({ [MEDIA_TICKET_HEADER]: mediaTickets.issue(paired.id, mediaId, sourceId, audience) }),
          readTrace: () =>
            ['direct', 'ticket']
              .map(mode => {
                const scoped = `${traceKey}\0${mode}\0`;
                const pairedTrace = mediaTraces.get(scoped + paired.id);
                const unpairedTrace = mediaTraces.get(scoped);
                const recent =
                  pairedTrace && (!unpairedTrace || pairedTrace.at >= unpairedTrace.at) ? pairedTrace : unpairedTrace;
                return recent && Date.now() - recent.at < 120000
                  ? [recent.phase, recent.status, recent.bytes, recent.length, recent.reason].join(',')
                  : '';
              })
              .join(';'),
        }),
        ...(trace && { trace }),
        ticketPlayback: Boolean(retry),
        delivered(deviceId, bytes, milliseconds, fromCache) {
          const screen = devices.get(deviceId)?.screen;
          if (!screen) return;
          if (fromCache) screen.cacheHits++;
          else screen.cacheMisses++;
          // Only uncached deliveries measure anything about the network.
          if (!fromCache) screen.throughput.add(bytes, milliseconds);
        },
        track: trackTransfer,
        transfers: deviceId => [...transfers.values()].filter(entry => !deviceId || entry.device === deviceId).length,
      });
    }
    if (pathname === '/api/screen/media') return reply(response, 410, { error: 'Ce lien vidéo n’est plus utilisé.' });
    const phoneManagesScreens = pathname === '/api/screen/approve' || pathname === '/api/screen/disconnect';
    if (pathname.startsWith('/api/screen/') && !phoneManagesScreens) {
      return screenRoutes(request, response, pathname, screenToken, now, secure);
    }

    const phone = devices.authenticate(cookie(request, COOKIE), 'phone');
    if (pathname === '/api/status' && request.method === 'GET') {
      return reply(
        response,
        200,
        { paired: Boolean(phone), active: isActive(now), ...(phone && phoneState(phone, url.searchParams)) },
        { [RELAY_INSTANCE_HEADER]: instance },
      );
    }
    if (pathname === '/api/pair' && request.method === 'POST') {
      if (pairing.blocked(peer)) return reply(response, 429, { error: 'Trop de tentatives. Réessaie dans une minute.' });
      if (!fixedCode && now - codeIssued > CODE_LIFETIME) rotateCode();
      const body = await readJSON(request);
      const entered = String(record(body)?.code ?? '');
      if (!/^\d{6}$/.test(entered) || !timingSafeEqual(Buffer.from(entered), Buffer.from(code))) {
        pairing.fail(peer);
        return reply(response, 401, { error: 'Code incorrect.' });
      }
      pairing.succeed(peer);
      // A code is used once: the next phone needs the new code shown on the computer.
      rotateCode();
      const paired = devices.pairPhone(browserLabel(request.headers['user-agent']));
      return reply(
        response,
        200,
        { paired: true, active: isActive(now), ...phoneState(paired.device) },
        { 'Set-Cookie': `${COOKIE}=${paired.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${4 * 3600}${secure}` },
      );
    }
    if (!pathname.startsWith('/api/')) return reply(response, 404, { error: 'Page introuvable.' });
    if (!phone) return reply(response, 401, { error: 'Appaire ton téléphone.' });
    if (pathname === '/api/command' && request.method === 'POST') return command(response, request, phone, now);
    if (pathname === '/api/devices' && request.method === 'GET')
      return reply(response, 200, { self: phone.id, devices: deviceList() });
    if (pathname === '/api/diagnostics' && request.method === 'GET') return reply(response, 200, diagnostics());
    if (request.method !== 'POST') return reply(response, 404, { error: 'Page introuvable.' });
    const body = record(await readJSON(request));
    if (!body) return reply(response, 400, { error: 'Requête invalide.' });
    if (pathname === '/api/screen/disconnect') {
      // One screen (`id`) or every screen.
      const target = typeof body.id === 'string' ? devices.get(body.id) : undefined;
      const removed = target?.role === 'screen' ? [target] : devices.revokeAll('screen');
      if (target?.role === 'screen') devices.revoke(target.id);
      for (const device of removed) screens.forget(device);
      screens.publish();
      sendCommands();
      return reply(response, 200, { connected: screens.connectedScreens() > 0 });
    }
    if (pathname === '/api/screen/approve' || pathname === '/api/devices/approve') {
      if (screenApprovals.blocked(peer)) return reply(response, 429, { error: 'Trop de tentatives. Réessaie dans une minute.' });
      const device = devices.approveScreen(body.code, { remember: body.remember === true });
      if (!device) {
        screenApprovals.fail(peer);
        return reply(response, 404, { error: 'Code écran incorrect ou expiré.' });
      }
      screenApprovals.succeed(peer);
      screens.publish();
      sendCommands();
      return reply(response, 200, { connected: true, id: device.id });
    }
    const managed = pathname.match(/^\/api\/devices\/([\w-]+)$/);
    if (managed?.[1]) {
      const result = await manage(managed[1], body);
      return reply(response, result.status, result.data);
    }
    return reply(response, 404, { error: 'Page introuvable.' });
  };
  const server = http.createServer(handler);
  if (tls) secureServer = https.createServer({ cert: tls.cert, key: tls.key }, handler);
  for (const listener of [server, secureServer]) {
    if (!listener) continue;
    listener.requestTimeout = 8000;
    listener.headersTimeout = 8000;
    listener.maxConnections = 256;
  }
  const housekeeping = setInterval(() => {
    for (const device of devices.prune()) screens.forget(device);
    const expired = registry.prune();
    for (const media of expired) closeTransfers(entry => entry.media === media.id);
  }, 30000);
  housekeeping.unref();
  server.on('close', () => {
    secureServer?.close();
    clearInterval(housekeeping);
    disconnect(false);
    prefetcher.stop();
    cache.clear();
    if ('close' in upstream && typeof upstream.close === 'function') upstream.close();
  });
  return {
    server,
    ...(secureServer && { secureServer }),
    instance,
    info: () => ({ code, urls: urls(portOf(server)) }),
    setLan(status, verified = [], error = '') {
      lanStatus = status;
      lanUrls = status === 'ready' ? verified : [];
      lanError = status === 'unavailable' ? error.slice(0, 300) : '';
    },
  };
}
