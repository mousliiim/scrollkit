/**
 * Remote state: the last snapshot from the relay plus connection facts. Components derive what they show from it;
 * local edits (a slider being dragged, a gesture in progress) live in the components that own them.
 *
 * The relay leaves out the lists the phone already holds (see `PhoneStatus.kept`): they are carried over here, so
 * the snapshot is always complete for the components.
 */
import type { PhoneRevisions, PhoneState, PhoneStatus } from '@scrollkit/protocol';
import { create } from 'zustand';
import { type ConnectionPhase, connectionPhase } from './playback';

export interface RemoteState {
  /** The relay answered at least once since the page opened. */
  answered: boolean;
  /** The relay answered the last request. */
  online: boolean;
  /** The last request to the relay failed. */
  failed: boolean;
  /** First failure of the current run of failures (ms), cleared by an answer. */
  failingSince: number | undefined;
  failures: number;
  paired: boolean;
  /** This page was paired earlier (an unpaired answer then means the session ended). */
  everPaired: boolean;
  /** The desktop player is open and polling. */
  available: boolean;
  /** A video is loaded in the desktop player. */
  playable: boolean;
  state: PhoneState | undefined;
  /** Revisions of the lists and replies this phone actually holds (sent back with the next status request). */
  held: Partial<PhoneRevisions>;
  /** When the last state arrived (`performance.now()`), for the position estimate. */
  receivedAt: number;
  /** Incremented when pairing starts so in-flight status responses are discarded. */
  revision: number;
  pairing: boolean;
  apply(result: PhoneStatus, receivedAt?: number): void;
  disconnect(now?: number): void;
  setPairing(pairing: boolean): void;
}

export const useRemote = create<RemoteState>(set => ({
  answered: false,
  online: false,
  failed: false,
  failingSince: undefined,
  failures: 0,
  paired: false,
  everPaired: false,
  available: false,
  playable: false,
  state: undefined,
  held: {},
  receivedAt: 0,
  revision: 0,
  pairing: false,
  apply: (result, receivedAt = performance.now()) =>
    set(current => {
      const available = result.paired && result.active;
      const previous = current.state;
      let state = result.state;
      const keptLists = Boolean(result.kept?.lists && previous);
      const keptComments = Boolean(result.kept?.comments && previous?.comments);
      if (state && previous) {
        if (keptLists) state = { ...state, history: previous.history, upNext: previous.upNext };
        if (keptComments) state = { ...state, comments: previous.comments };
      }
      const revisions = result.revisions;
      const held: Partial<PhoneRevisions> =
        state && revisions
          ? {
              lists: revisions.lists,
              ...((keptComments || state.comments) && { comments: revisions.comments }),
            }
          : {};
      return {
        answered: true,
        online: true,
        failed: false,
        failingSince: undefined,
        failures: 0,
        paired: result.paired,
        everPaired: current.everPaired || result.paired,
        available,
        playable: available && (state?.playable ?? true),
        state,
        held,
        receivedAt,
      };
    }),
  disconnect: (now = Date.now()) =>
    set(current => ({
      online: false,
      failed: true,
      failingSince: current.failingSince ?? now,
      failures: current.failures + 1,
      available: false,
      playable: false,
    })),
  setPairing: pairing => set(current => ({ pairing, revision: pairing ? current.revision + 1 : current.revision })),
}));

/** Connection phase of the phone, from the store (see `connectionPhase`). */
export function phaseOf(
  state: Pick<RemoteState, 'answered' | 'failingSince' | 'paired' | 'available'>,
  now = Date.now(),
): ConnectionPhase {
  return connectionPhase({
    answered: state.answered,
    failingSince: state.failingSince,
    paired: state.paired,
    active: state.available,
    now,
  });
}
