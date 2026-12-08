/** Sending commands to the desktop player through the relay. */
import { call, receivedId } from './api';
import { useFeedback } from './feedback';
import { useRemote } from './store';

/** Continuous adjustments: the next regular status shows their result, no extra refresh is needed. */
const ADJUSTMENTS = new Set([
  'speed',
  'speed-preview',
  'volume',
  'comment-size',
  'comment-transparency',
  'comment-speed',
  'zoom',
  'scroll',
]);
/** Delay before refreshing the state after a command, so the player had time to apply it. */
const REFRESH_AFTER_MS = 330;

let refresh: () => void = () => {};
/** Registers the status refresh used after commands (set once by the app). */
export const setRefresher = (callback: () => void) => {
  refresh = callback;
};
export const refreshNow = () => refresh();
export const refreshSoon = () => {
  setTimeout(() => refresh(), REFRESH_AFTER_MS);
};

export interface SendContext {
  /** Dialog whose feedback line shows errors. */
  dialog?: 'playback' | 'comments' | undefined;
}

export async function send(command: string, options: Record<string, unknown> = {}, context: SendContext = {}): Promise<void> {
  const { available, playable } = useRemote.getState();
  const feedback = useFeedback.getState();
  const discovering = command === 'shuffle' || command === 'search';
  if (discovering ? !available || feedback.discoverySending : command === 'phone-replies' ? !available : !playable) return;
  if (discovering) feedback.set({ discoverySending: true });
  feedback.set({ notice: '' });
  try {
    const result = await call('command', { command, ...options });
    const id = receivedId(result);
    if (id && discovering) {
      useFeedback.getState().set({
        discovery: { id, command, topic: typeof options.topic === 'string' ? options.topic : undefined, started: Date.now() },
      });
    }
    if (!ADJUSTMENTS.has(command)) refreshSoon();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const update: Partial<Parameters<typeof feedback.set>[0]> = { notice: message };
    if (context.dialog === 'comments') update.commentsFeedback = message;
    else if (context.dialog === 'playback') update.playbackFeedback = message;
    useFeedback.getState().set(update);
    refresh();
  } finally {
    if (discovering) useFeedback.getState().set({ discoverySending: false });
  }
}
