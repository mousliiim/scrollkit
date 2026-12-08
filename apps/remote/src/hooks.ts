/** Hooks shared by the views: playback position, seeking and zoom with optimistic local values. */
import type { RemoteZoom } from '@scrollkit/protocol';
import { useEffect, useRef, useState } from 'react';
import { send } from './commands';
import { createLatest } from './pacing';
import { estimatePosition } from './playback';
import { useRemote } from './store';

/** How often the position on screen advances (a CSS transition smooths the bar in between). */
const TICK_MS = 250;
/** After a seek, the phone shows its target until the desktop reports a nearby position, or this long. */
const SEEK_HOLD_MS = 2500;

const seeker = createLatest<{ key: string; time: number }>(value => send('seek', value), 120);
let heldSeek: { key: string; time: number; until: number } | undefined;

/** Moves the desktop video to `time` (seconds) if it still shows `key`. */
export function seekTo(key: string, time: number): void {
  if (!key) return;
  heldSeek = { key, time, until: performance.now() + SEEK_HOLD_MS };
  seeker.push({ key, time: Math.max(0, time) });
}

/** Position of the desktop video, advanced locally between reports. `active`: tick only while shown. */
export function usePosition(active: boolean): { time: number; duration: number; key: string } {
  const state = useRemote(store => store.state);
  const receivedAt = useRemote(store => store.receivedAt);
  const [now, setNow] = useState(() => performance.now());
  const playing = state?.paused === false && !state.stalled;

  useEffect(() => {
    if (!active || !playing) return;
    const timer = setInterval(() => {
      if (!document.hidden) setNow(performance.now());
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [active, playing]);

  const key = state?.key ?? '';
  const duration = state?.duration ?? 0;
  if (!state) return { time: 0, duration: 0, key };
  const at = Math.max(now, receivedAt);
  let time = estimatePosition(
    {
      time: state.time,
      duration,
      paused: state.paused,
      stalled: state.stalled,
      rate: state.rate,
      age: state.age,
      receivedAt,
    },
    at,
  );
  if (heldSeek && heldSeek.key === key) {
    if (at > heldSeek.until || Math.abs(state.time - heldSeek.time) < 1.2) heldSeek = undefined;
    else time = heldSeek.time;
  }
  return { time, duration, key };
}

const zoomer = createLatest<RemoteZoom>(value => send('zoom', { ...value }), 70);
/** A zoom chosen on the phone wins over the reports for this long (the desktop applies it with a short animation). */
const ZOOM_HOLD_MS = 900;

/** Zoom of the desktop picture: the reported one, or the one being set from this phone. */
export function useZoom(): { zoom: RemoteZoom | null; setZoom(next: RemoteZoom): void } {
  const reported = useRemote(store => store.state?.zoom ?? null);
  const [local, setLocal] = useState<RemoteZoom | null>(null);
  const until = useRef(0);
  useEffect(() => {
    if (!local) return;
    const timer = setTimeout(() => setLocal(null), Math.max(0, until.current - performance.now()));
    return () => clearTimeout(timer);
  }, [local]);
  return {
    zoom: reported ? (local ?? reported) : null,
    setZoom(next) {
      const value = {
        scale: Math.min(8, Math.max(1, next.scale)),
        x: Math.min(1, Math.max(0, next.x)),
        y: Math.min(1, Math.max(0, next.y)),
      };
      until.current = performance.now() + ZOOM_HOLD_MS;
      setLocal(value);
      zoomer.push(value);
    },
  };
}
