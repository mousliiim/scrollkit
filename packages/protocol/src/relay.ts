/**
 * HTTP contracts of the local relay. Clients parse every response with these functions so a
 * mismatched or corrupted payload degrades to a safe default instead of breaking the UI.
 */
import { PLAYBACK_STATES, type PlaybackState, QUALITY_MODES, type QualityMode } from './engine';
import { type RemoteCommand, type RemoteStatus, remoteCommand, remoteStatus } from './remote';
import { boundedText, record } from './values';

/** A local folder path: at most 400 characters, no control characters. */
const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 400 && ![...value].some(character => character.charCodeAt(0) < 32);

/** `GET /api/desktop/info` (extension only). */
export interface DesktopInfo {
  code: string;
  urls: string[];
  active: boolean;
  /** Phones holding a valid pairing session. */
  phones: number;
  /** An external screen is connected. */
  screen: boolean;
  /** Local-network access; `urls` are only listed once it is verified (`ready`). */
  lan: 'off' | 'checking' | 'ready' | 'unavailable';
  /** Why the local network is unavailable (relay message, ≤ 300 characters). */
  lanError: string;
  /** The relay was started by a double-click launcher. */
  launcher: boolean;
  /** Folder of that launcher on this computer ('' when unknown). */
  folder: string;
  /** Paired phones and screens. */
  devices: DeviceSummary[];
}

/** A paired device as listed to the desktop and to phones (`GET /api/devices`). */
export interface DeviceSummary {
  id: string;
  role: 'phone' | 'screen';
  /** Order of pairing per role, for default names ("Screen 2"). */
  number: number;
  /** Name chosen by a person ('' = default name). */
  name: string;
  /** Approximate browser and platform ("Safari · iPhone"). */
  browser: string;
  online: boolean;
  remembered: boolean;
  expiresAt: number;
  /** Screens only. */
  state?: PlaybackState;
  quality?: QualityMode;
  audio?: 'here' | 'requested' | 'off';
  /** Quality label of what plays (`720p`). */
  label?: string;
  error?: string;
}

const DEVICE_ID = /^[\w-]{8,32}$/;

export function deviceSummaries(value: unknown): DeviceSummary[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 48).flatMap((item): DeviceSummary[] => {
    const input = record(item);
    if (!input || typeof input.id !== 'string' || !DEVICE_ID.test(input.id)) return [];
    if (input.role !== 'phone' && input.role !== 'screen') return [];
    const number = typeof input.number === 'number' && Number.isSafeInteger(input.number) ? Math.max(0, input.number) : 0;
    const expiresAt = typeof input.expiresAt === 'number' && Number.isSafeInteger(input.expiresAt) ? input.expiresAt : 0;
    const summary: DeviceSummary = {
      id: input.id,
      role: input.role,
      number,
      name: boundedText(input.name, 40),
      browser: boundedText(input.browser, 48),
      online: input.online === true,
      remembered: input.remembered === true,
      expiresAt,
    };
    if (input.role === 'screen') {
      summary.state = (PLAYBACK_STATES as readonly unknown[]).includes(input.state) ? (input.state as PlaybackState) : 'idle';
      summary.quality = (QUALITY_MODES as readonly unknown[]).includes(input.quality) ? (input.quality as QualityMode) : 'auto';
      summary.audio = input.audio === 'here' || input.audio === 'requested' ? input.audio : 'off';
      summary.label = boundedText(input.label, 16);
      summary.error = boundedText(input.error, 32);
    }
    return [summary];
  });
}

const LAN_URL = /^http:\/\/\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}\/$/;

export function desktopInfo(value: unknown): DesktopInfo {
  const input = record(value);
  return {
    code: typeof input?.code === 'string' && /^\d{6}$/.test(input.code) ? input.code : '',
    urls: Array.isArray(input?.urls)
      ? input.urls.filter((url): url is string => typeof url === 'string' && LAN_URL.test(url)).slice(0, 8)
      : [],
    active: input?.active === true,
    phones: typeof input?.phones === 'number' && Number.isInteger(input.phones) ? Math.max(0, Math.min(input.phones, 99)) : 0,
    screen: input?.screen === true,
    lan:
      input?.lan === 'off' || input?.lan === 'checking' || input?.lan === 'ready' || input?.lan === 'unavailable'
        ? input.lan
        : 'off',
    lanError: typeof input?.lanError === 'string' ? input.lanError.slice(0, 300) : '',
    launcher: input?.launcher === true,
    folder: isPath(input?.folder) ? input.folder : '',
    devices: deviceSummaries(input?.devices),
  };
}

/** `POST /api/desktop/poll` (extension only): commands queued by phones since the last poll. */
export interface DesktopPoll {
  screenConnected: boolean;
  screenAudio: boolean;
  commands: RemoteCommand[];
}

export function desktopPoll(value: unknown): DesktopPoll {
  const input = record(value);
  return {
    screenConnected: input?.screenConnected === true,
    screenAudio: input?.screenAudio === true,
    commands: Array.isArray(input?.commands)
      ? input.commands.slice(0, 32).flatMap((value): RemoteCommand[] => {
          const command = remoteCommand(value);
          return command ? [command] : [];
        })
      : [],
  };
}

/** Player state as seen by a paired phone (`GET /api/status`, `POST /api/pair`). */
export type PhoneState = Omit<RemoteStatus, 'media'> & {
  screenConnected: boolean;
  /** How old the desktop's report is (ms): phones advance the position by this much while it plays. */
  age: number;
};

/**
 * Revisions of the heavy parts of a phone state. A phone sends back the revisions it holds
 * (`GET /api/status?lists=…&comments=…`); when they still match, the relay leaves those parts out and says so.
 */
export interface PhoneRevisions {
  /** History and "Up next". */
  lists: string;
  comments: string;
}

export interface PhoneStatus {
  paired: boolean;
  active: boolean;
  state?: PhoneState;
  revisions?: PhoneRevisions;
  /** Parts left out because the phone already holds this revision: keep the previous ones. */
  kept?: { lists: boolean; comments: boolean };
}

const REVISION = /^[a-z0-9]{1,16}$/;
export const isRevision = (value: unknown): value is string => typeof value === 'string' && REVISION.test(value);

export function phoneStatus(value: unknown): PhoneStatus {
  const input = record(value);
  const paired = input?.paired === true;
  const state = paired ? record(input?.state) : undefined;
  if (!state) return { paired, active: input?.active === true };
  const { media: _media, ...status } = remoteStatus(state);
  const revisions = record(input?.revisions);
  const kept = record(input?.kept);
  return {
    paired,
    active: input?.active === true,
    state: {
      ...status,
      comments: status.comments,
      screenConnected: state.screenConnected === true,
      age: typeof state.age === 'number' && Number.isFinite(state.age) ? Math.max(0, Math.min(Math.round(state.age), 60_000)) : 0,
    },
    ...(revisions &&
      isRevision(revisions.lists) &&
      isRevision(revisions.comments) && { revisions: { lists: revisions.lists, comments: revisions.comments } }),
    ...(kept && { kept: { lists: kept.lists === true, comments: kept.comments === true } }),
  };
}

/** Error body returned by every relay route that fails. */
export function relayError(value: unknown, fallback: string): string {
  const message = record(value)?.error;
  return typeof message === 'string' && message.length <= 300 ? message : fallback;
}
