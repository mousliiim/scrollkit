/**
 * Bridge between the open player and the local relay (through the service worker, which owns the
 * optional host permission). Long-polls for phone commands while the player is open.
 */
import { CHANNELS, desktopPoll, type RemoteCommand, remoteCommand } from '@scrollkit/protocol';
import { browser } from 'wxt/browser';

interface PollResult {
  disabled?: boolean;
  offline?: boolean;
  /** The message did not reach the service worker (it was stopped or is restarting). */
  failed?: boolean;
  screenConnected?: boolean;
  screenAudio?: boolean;
  commands?: RemoteCommand[];
}

interface Session {
  owner?: Window | undefined;
  timer?: number;
}

/** Delay before the next long poll: immediate while online, slower when the relay is unreachable. */
const NEXT_POLL_MS = 80;
const OFFLINE_RETRY_MS = 2500;
/**
 * Retry delay when the service worker did not answer. Chrome stops idle workers (and DevTools can stop
 * them at any time); the next message restarts the worker, so the session must survive the rejection.
 */
const FAILED_RETRY_MS = 250;
/** Minimum interval between two "wake" requests sent to flush screen updates. */
const WAKE_INTERVAL_MS = 145;

const FAILED: PollResult = { failed: true };

function readPoll(value: unknown): PollResult {
  if (value === FAILED) return FAILED;
  if (!value || typeof value !== 'object') return { disabled: true };
  if ('disabled' in value && value.disabled === true) return { disabled: true };
  if ('offline' in value && value.offline === true) return { offline: true };
  return desktopPoll(value);
}

export interface RemoteRelay {
  start(): void;
  sync(): void;
  stop(): void;
  /** Restarts polling from the window that now hosts the player (tab ↔ mini player). */
  rebind(): void;
}

export function createRemoteRelay(
  host: HTMLElement,
  getState: () => unknown,
  execute: (command: RemoteCommand) => void,
  routeDisplay: (connected: boolean, audio: boolean) => void,
  /** Link to the relay, for the player's header indicator. */
  onLink: (link: 'off' | 'online' | 'offline') => void = () => {},
): RemoteRelay {
  let session: Session | undefined;
  let screenConnected = false;
  let lastWake = Number.NEGATIVE_INFINITY;
  const send = (type: 'poll' | 'wake' | 'stop', state?: unknown): Promise<unknown> =>
    browser.runtime.sendMessage({ channel: CHANNELS.remotePoll, type, state }).catch(() => FAILED);

  async function poll(current: Session): Promise<void> {
    current.owner = undefined;
    const result = readPoll(await send('poll', getState()));
    if (session !== current) return;
    if (!result.failed) {
      screenConnected = result.screenConnected === true;
      routeDisplay(screenConnected, result.screenAudio === true);
      onLink(result.disabled ? 'off' : result.offline ? 'offline' : 'online');
    }
    // An updated or removed extension leaves this content script orphaned: stop instead of retrying.
    if (result.disabled || (result.failed && !browser.runtime?.id)) {
      session = undefined;
      return;
    }
    for (const value of result.commands ?? []) {
      const command = remoteCommand(value);
      if (!command) continue;
      try {
        execute(command);
      } catch (error) {
        console.error('ScrollKit remote command failed.', error);
      }
    }
    const owner = host.ownerDocument.defaultView;
    if (!owner) return;
    current.owner = owner;
    const delay = result.failed ? FAILED_RETRY_MS : result.offline ? OFFLINE_RETRY_MS : NEXT_POLL_MS;
    current.timer = owner.setTimeout(() => void poll(current), delay);
  }

  return {
    start() {
      if (session) return;
      session = {};
      void poll(session);
    },
    sync() {
      const now = performance.now();
      if (!session || !screenConnected || session.owner || now - lastWake < WAKE_INTERVAL_MS) return;
      lastWake = now;
      void send('wake');
    },
    stop() {
      screenConnected = false;
      routeDisplay(false, false);
      onLink('off');
      if (!session) return;
      if (session.timer !== undefined) session.owner?.clearTimeout(session.timer);
      session = undefined;
      void send('stop');
    },
    rebind() {
      if (!session?.owner) return;
      if (session.timer !== undefined) session.owner.clearTimeout(session.timer);
      const next: Session = {};
      session = next;
      void poll(next);
    },
  };
}
