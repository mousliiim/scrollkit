import { createAdjustments } from '../adjustments';
import { send } from '../commands';
import { useRemote } from '../store';

/** Paced queue shared by every slider of the remote. */
export const adjustments = createAdjustments(
  (command, options) => send(command, options),
  () => useRemote.getState().playable,
);
