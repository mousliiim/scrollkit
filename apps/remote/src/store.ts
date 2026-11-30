/**
 * Remote state: the last snapshot from the relay plus connection flags. Components derive what they
 * show from it; local edits (sliders being dragged) live in the components that own them.
 */
import type { PhoneState, PhoneStatus } from '@scrollkit/protocol';
import { create } from 'zustand';

export interface RemoteState {
  /** The relay answered the last request. */
  online: boolean;
  /** The last request to the relay failed. */
  failed: boolean;
  paired: boolean;
  /** The desktop player is open and polling. */
  available: boolean;
  /** A video is loaded in the desktop player. */
  playable: boolean;
  state: PhoneState | undefined;
  /** Incremented when pairing starts so in-flight status responses are discarded. */
  revision: number;
  pairing: boolean;
  apply(result: PhoneStatus): void;
  disconnect(): void;
  setPairing(pairing: boolean): void;
}

export const useRemote = create<RemoteState>(set => ({
  online: false,
  failed: false,
  paired: false,
  available: false,
  playable: false,
  state: undefined,
  revision: 0,
  pairing: false,
  apply: result =>
    set(() => {
      const available = result.paired && result.active;
      return {
        online: true,
        failed: false,
        paired: result.paired,
        available,
        playable: available && (result.state?.playable ?? true),
        state: result.state,
      };
    }),
  disconnect: () => set({ online: false, failed: true, available: false, playable: false }),
  setPairing: pairing => set(current => ({ pairing, revision: pairing ? current.revision + 1 : current.revision })),
}));
