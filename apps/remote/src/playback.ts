/**
 * Pure helpers of the remote: where the video is now, and in which connection state the phone is.
 * No DOM and no store, so the rules are unit tested.
 */

export interface PositionSample {
  /** Position reported by the desktop (s). */
  time: number;
  duration: number;
  paused: boolean;
  stalled: boolean;
  rate: number;
  /** Age of the desktop report when the relay answered (ms). */
  age: number;
  /** When the phone received it (ms, same clock as `now`). */
  receivedAt: number;
}

/** Position the desktop video has reached by `now`: the report advanced by its age while it plays. */
export function estimatePosition(sample: PositionSample, now: number): number {
  const { time, duration, paused, stalled, rate } = sample;
  if (paused || stalled || !(rate > 0)) return clampTime(time, duration);
  const elapsed = Math.max(0, sample.age + now - sample.receivedAt) / 1000;
  const position = time + elapsed * rate;
  // Short videos loop on X; a longer one moves on to the next video, which the next report shows.
  if (duration > 0 && position >= duration) return position % duration;
  return position;
}

const clampTime = (time: number, duration: number) => (duration > 0 ? Math.min(Math.max(0, time), duration) : Math.max(0, time));

/** `m:ss` or `h:mm:ss`, with tabular digits in the interface. */
export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Seconds that a drag across the whole touch pad covers: the whole video when short, 2 minutes at most. */
export const scrubSpan = (duration: number) => Math.min(120, Math.max(10, duration || 30));

export type ConnectionPhase =
  /** No answer from the relay yet. */
  | 'connecting'
  /** The relay answered, the phone is not paired (first visit, expired session or restarted relay). */
  | 'unpaired'
  /** Paired, the ScrollKit player is closed on the computer. */
  | 'idle'
  /** Paired, the player is open. */
  | 'ready'
  /** The relay stopped answering a moment ago: the last state stays on screen while the phone retries. */
  | 'reconnecting'
  /** The relay has not answered for a while. */
  | 'offline';

/** After this long without an answer, the phone stops saying it reconnects and explains what to check. */
export const OFFLINE_AFTER_MS = 6000;

export interface ConnectionFacts {
  /** The relay has answered at least once. */
  answered: boolean;
  /** The last request failed, since `failingSince` (ms). */
  failingSince: number | undefined;
  paired: boolean;
  active: boolean;
  now: number;
}

export function connectionPhase({ answered, failingSince, paired, active, now }: ConnectionFacts): ConnectionPhase {
  if (failingSince !== undefined) {
    if (!answered) return now - failingSince < OFFLINE_AFTER_MS ? 'connecting' : 'offline';
    return now - failingSince < OFFLINE_AFTER_MS ? 'reconnecting' : 'offline';
  }
  if (!answered) return 'connecting';
  if (!paired) return 'unpaired';
  return active ? 'ready' : 'idle';
}

/** Delay before the next status request: steady while connected, backing off while the relay is unreachable. */
export function pollDelay(phase: ConnectionPhase, failures: number): number {
  if (phase === 'reconnecting' || phase === 'offline' || (phase === 'connecting' && failures > 0)) {
    return Math.min(5000, 1200 * 2 ** Math.min(3, Math.max(0, failures - 1)));
  }
  return 1200;
}

/**
 * Short date of a post or reply as X sends it ("Wed Nov 27 10:24:00 +0000 2026"): time today, day and month this
 * year, full date otherwise. Anything that is not a date is shown as received.
 */
export function formatPostDate(raw: string, language: string, now = new Date()): string {
  const date = new Date(raw);
  if (!raw || Number.isNaN(date.getTime())) return raw;
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(date);
  return new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  }).format(date);
}
