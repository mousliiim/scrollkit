import { language } from '@scrollkit/i18n';
import type { RemotePanel, RemoteZoom } from '@scrollkit/protocol';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { send } from '../commands';
import { capturePointer, createGestureRecognizer, type GestureEvent, holdTouches } from '../gestures';
import { seekTo, usePosition, useZoom } from '../hooks';
import { createAccumulator } from '../pacing';
import { formatTime, scrubSpan } from '../playback';
import { useRemote } from '../store';

/** Panel heights scrolled on the computer by a two-finger move across the whole pad. */
const SCROLL_GAIN = 1.6;
/** One step of the zoom buttons (same as the player's + / − keys). */
const ZOOM_STEP = 1.5;

const PANELS: Record<RemotePanel, string> = {
  'up-next': 'À suivre',
  replies: 'Réponses',
  history: 'Historique',
  'x-feed': 'Fil X',
};

type Feedback =
  | { kind: 'drag'; dy: number }
  | { kind: 'swipe'; direction: 'next' | 'previous' }
  | { kind: 'tap'; playing: boolean }
  | { kind: 'scrub'; time: number; delta: number }
  | { kind: 'zoom'; scale: number }
  | { kind: 'scroll'; panel: RemotePanel | null }
  | { kind: 'notice'; text: string };

const scroller = createAccumulator(delta => send('scroll', { delta }), { spacing: 70, limit: 3 });

const zoomFormat = () => new Intl.NumberFormat(language(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Zoom of the computer's picture: −, level, +, reset. Shown when the player can zoom the video on screen. */
function ZoomRow({ zoom, setZoom }: { zoom: RemoteZoom; setZoom(next: RemoteZoom): void }) {
  const { t } = useLanguage();
  const playable = useRemote(store => store.playable);
  const screen = useRemote(store => store.state?.screenConnected === true);
  const zoomed = zoom.scale > 1.001;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled row of zoom buttons; a fieldset changes the layout.
    <div className="zoom-row" role="group" aria-labelledby="zoom-title">
      <span id="zoom-title" className="zoom-title">
        {t('Zoom sur l’ordinateur')}
        {screen ? <small>{t('L’écran externe garde l’image entière.')}</small> : null}
      </span>
      <div className="zoom-buttons">
        <button
          type="button"
          className="icon-button"
          data-zoom="out"
          aria-label={t('Dézoomer')}
          disabled={!playable || !zoomed}
          onClick={() => setZoom({ ...zoom, scale: zoom.scale / ZOOM_STEP })}
        >
          <LucideIcon name="zoom-out" />
        </button>
        <output id="zoom-level" className="zoom-level" aria-live="polite">
          {`${zoomFormat().format(zoom.scale)}×`}
        </output>
        <button
          type="button"
          className="icon-button"
          data-zoom="in"
          aria-label={t('Zoomer')}
          disabled={!playable || zoom.scale >= 7.99}
          onClick={() => setZoom({ ...zoom, scale: zoom.scale * ZOOM_STEP })}
        >
          <LucideIcon name="zoom-in" />
        </button>
        <button
          type="button"
          className="icon-button"
          data-zoom="reset"
          aria-label={t('Réinitialiser le zoom')}
          disabled={!playable || !zoomed}
          onClick={() => setZoom({ scale: 1, x: 0.5, y: 0.5 })}
        >
          <LucideIcon name="refresh" />
        </button>
      </div>
    </div>
  );
}

/**
 * The touch pad: the computer's video under the thumb, without looking at the phone. Swipe up or down to change
 * video, tap to play or pause, drag sideways to move in the video; pinch to zoom the picture, and once zoomed one
 * finger moves around it; two fingers together scroll the panel open beside the video. Every gesture shows what
 * it does at once, and the buttons of the other mode do the same things.
 */
export function TouchPad({ active }: { active: boolean }) {
  const { t } = useLanguage();
  const playable = useRemote(store => store.playable);
  const paused = useRemote(store => store.state?.paused !== false);
  const panel = useRemote(store => store.state?.panel ?? null);
  const position = usePosition(active);
  const { zoom, setZoom } = useZoom();
  const [feedback, setFeedback] = useState<Feedback | undefined>();
  const surface = useRef<HTMLDivElement>(null);
  const clear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrubStart = useRef(0);
  const pinchStart = useRef<RemoteZoom | undefined>(undefined);
  const panZoom = useRef<RemoteZoom | undefined>(undefined);

  const show = (next: Feedback | undefined, holdMs = 0) => {
    clearTimeout(clear.current);
    setFeedback(next);
    if (next && holdMs) clear.current = setTimeout(() => setFeedback(undefined), holdMs);
  };
  useEffect(() => () => clearTimeout(clear.current), []);
  // Values and actions the gesture callbacks read without re-creating the recognizer.
  const live = useRef({ position, zoom, playable, paused, panel, show, setZoom });
  live.current = { position, zoom, playable, paused, panel, show, setZoom };

  const recognizer = useMemo(
    () =>
      createGestureRecognizer((event: GestureEvent) => {
        const { position: now, zoom: currentZoom, playable: canPlay, paused: isPaused } = live.current;
        const size = surface.current?.getBoundingClientRect() ?? { width: 320, height: 320 };
        if (!canPlay) {
          if (event.type === 'tap' || event.type === 'swipe')
            live.current.show({ kind: 'notice', text: 'Aucune vidéo en cours.' }, 1400);
          return;
        }
        switch (event.type) {
          case 'tap':
            void send('toggle-play');
            live.current.show({ kind: 'tap', playing: isPaused }, 650);
            break;
          case 'drag':
            live.current.show({ kind: 'drag', dy: event.dy });
            break;
          case 'drag-cancel':
            live.current.show(undefined);
            break;
          case 'swipe':
            void send(event.direction);
            navigator.vibrate?.(8);
            live.current.show({ kind: 'swipe', direction: event.direction }, 700);
            break;
          case 'scrub': {
            if (!scrubStart.current) scrubStart.current = now.time || 0.001;
            const delta = (event.dx / Math.max(1, size.width)) * scrubSpan(now.duration);
            const target = Math.max(0, Math.min(now.duration || Number.POSITIVE_INFINITY, scrubStart.current + delta));
            live.current.show({ kind: 'scrub', time: target, delta: target - scrubStart.current });
            break;
          }
          case 'scrub-end': {
            const delta = (event.dx / Math.max(1, size.width)) * scrubSpan(now.duration);
            const base = scrubStart.current || now.time;
            const target = Math.max(0, Math.min(now.duration || Number.POSITIVE_INFINITY, base + delta));
            scrubStart.current = 0;
            seekTo(now.key, target);
            live.current.show({ kind: 'scrub', time: target, delta: target - base }, 700);
            break;
          }
          case 'scrub-cancel':
            scrubStart.current = 0;
            live.current.show(undefined);
            break;
          case 'pinch': {
            if (!currentZoom) {
              live.current.show({ kind: 'notice', text: 'Le zoom n’est pas disponible pour cette vidéo.' }, 1400);
              return;
            }
            pinchStart.current ??= currentZoom;
            const base = pinchStart.current;
            const scale = Math.min(8, Math.max(1, base.scale * event.scale));
            live.current.setZoom({
              scale,
              x: base.x - event.dx / Math.max(1, size.width) / scale,
              y: base.y - event.dy / Math.max(1, size.height) / scale,
            });
            live.current.show({ kind: 'zoom', scale });
            break;
          }
          case 'pinch-end':
            pinchStart.current = undefined;
            live.current.show(live.current.zoom ? { kind: 'zoom', scale: live.current.zoom.scale } : undefined, 700);
            break;
          case 'pan': {
            const base = panZoom.current ?? currentZoom;
            if (!base) return;
            const next = {
              scale: base.scale,
              x: base.x - event.dx / Math.max(1, size.width) / base.scale,
              y: base.y - event.dy / Math.max(1, size.height) / base.scale,
            };
            panZoom.current = { ...next, x: Math.min(1, Math.max(0, next.x)), y: Math.min(1, Math.max(0, next.y)) };
            live.current.setZoom(panZoom.current);
            live.current.show({ kind: 'zoom', scale: base.scale });
            break;
          }
          case 'pan-end':
            panZoom.current = undefined;
            live.current.show(undefined);
            break;
          case 'scroll':
            if (!live.current.panel) {
              live.current.show({ kind: 'scroll', panel: null }, 1200);
              return;
            }
            scroller.add((-event.dy / Math.max(1, size.height)) * SCROLL_GAIN);
            live.current.show({ kind: 'scroll', panel: live.current.panel });
            break;
          case 'scroll-end':
            clearTimeout(clear.current);
            clear.current = setTimeout(() => setFeedback(undefined), 500);
            break;
        }
      }),
    // The recognizer lives as long as the pad; it reads fresh values and actions through `live`.
    [],
  );

  const zoomed = (zoom?.scale ?? 1) > 1.001;
  useEffect(() => recognizer.setZoomed(zoomed), [recognizer, zoomed]);

  // Fingers come from touch events: the page never scrolls or zooms under them, so iOS Safari cannot cancel a
  // gesture halfway (it does with pointer events when it believes the finger scrolls the page).
  useEffect(() => {
    const pad = surface.current;
    if (!pad) return;
    const release = holdTouches(pad);
    const each = (event: TouchEvent, handler: 'down' | 'move' | 'up') => {
      for (const touch of Array.from(event.changedTouches)) {
        recognizer[handler](touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
      }
    };
    const start = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
      if (event.touches.length === event.changedTouches.length) recognizer.reset();
      each(event, 'down');
    };
    const move = (event: TouchEvent) => each(event, 'move');
    const end = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
      each(event, 'up');
    };
    const cancel = (event: TouchEvent) => {
      for (const touch of Array.from(event.changedTouches)) recognizer.cancel(touch.identifier);
    };
    pad.addEventListener('touchstart', start, { passive: false });
    pad.addEventListener('touchmove', move, { passive: false });
    pad.addEventListener('touchend', end, { passive: false });
    pad.addEventListener('touchcancel', cancel);
    return () => {
      release();
      pad.removeEventListener('touchstart', start);
      pad.removeEventListener('touchmove', move);
      pad.removeEventListener('touchend', end);
      pad.removeEventListener('touchcancel', cancel);
    };
  }, [recognizer]);

  // Mouse and pen (the remote opened on a computer or a tablet with a stylus); touch goes through the handlers above.
  const pointer = (handler: 'down' | 'move' | 'up') => (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    if (event.pointerType === 'mouse' && event.buttons === 0 && handler !== 'up') return;
    if (handler === 'down') {
      if (event.isPrimary) recognizer.reset();
      capturePointer(event.currentTarget, event.pointerId);
    }
    recognizer[handler](event.pointerId, event.clientX, event.clientY, event.timeStamp);
  };

  return (
    <div className="touchpad-area">
      <div
        ref={surface}
        id="touchpad"
        className="touchpad"
        data-zoomed={zoomed || undefined}
        data-feedback={feedback?.kind}
        role="application"
        aria-roledescription={t('Pavé tactile')}
        aria-label={t('Pavé tactile : glisse vers le haut ou le bas pour changer de vidéo, touche pour lire ou mettre en pause.')}
        aria-disabled={!playable || undefined}
        onPointerDown={pointer('down')}
        onPointerMove={pointer('move')}
        onPointerUp={pointer('up')}
        onPointerCancel={event => {
          if (event.pointerType !== 'touch') recognizer.cancel(event.pointerId);
        }}
        onContextMenu={event => event.preventDefault()}
      >
        <PadFeedback feedback={feedback} zoomed={zoomed} playable={playable} />
      </div>
      {zoom ? <ZoomRow zoom={zoom} setZoom={setZoom} /> : null}
    </div>
  );
}

/** What the pad shows: the gesture in progress, its result, or the gestures available. */
function PadFeedback({ feedback, zoomed, playable }: { feedback: Feedback | undefined; zoomed: boolean; playable: boolean }) {
  const { t } = useLanguage();
  if (!feedback) {
    return (
      <div className="pad-hints" aria-hidden="true">
        <span className="pad-hint-main">
          <LucideIcon name="up" />
          <LucideIcon name="down" />
        </span>
        <strong>{t(zoomed ? 'Glisse pour te déplacer dans l’image' : 'Glisse pour changer de vidéo')}</strong>
        <small>{t(playable ? 'Touche pour lire ou mettre en pause' : 'Aucune vidéo en cours.')}</small>
        <ul>
          <li>
            <LucideIcon name="left" /> {t('Glisser sur le côté : avancer ou reculer')}
          </li>
          <li>
            <LucideIcon name="zoom-in" /> {t('Pincer : zoomer')}
          </li>
          <li>
            <LucideIcon name="pad" /> {t('Deux doigts : faire défiler le panneau')}
          </li>
        </ul>
      </div>
    );
  }
  switch (feedback.kind) {
    case 'drag': {
      const progress = Math.min(1, Math.abs(feedback.dy) / 72);
      const next = feedback.dy < 0;
      return (
        <div className="pad-drag" style={{ transform: `translateY(${feedback.dy * 0.35}px)`, opacity: 0.4 + progress * 0.6 }}>
          <LucideIcon name={next ? 'down' : 'up'} />
          <strong>{t(next ? 'Vidéo suivante' : 'Vidéo précédente')}</strong>
        </div>
      );
    }
    case 'swipe':
      return (
        <div className="pad-result" data-direction={feedback.direction} role="status">
          <LucideIcon name={feedback.direction === 'next' ? 'down' : 'up'} />
          <strong>{t(feedback.direction === 'next' ? 'Vidéo suivante' : 'Vidéo précédente')}</strong>
        </div>
      );
    case 'tap':
      return (
        <div className="pad-result" role="status">
          <LucideIcon name={feedback.playing ? 'play' : 'pause'} />
          <strong>{t(feedback.playing ? 'Lecture' : 'Pause')}</strong>
        </div>
      );
    case 'scrub':
      return (
        <div className="pad-result" role="status">
          <strong className="pad-time">{formatTime(feedback.time)}</strong>
          <small>{`${feedback.delta < 0 ? '−' : '+'}${formatTime(Math.abs(feedback.delta))}`}</small>
        </div>
      );
    case 'zoom':
      return (
        <div className="pad-result" role="status">
          <LucideIcon name="zoom-in" />
          <strong>{`${zoomFormat().format(feedback.scale)}×`}</strong>
        </div>
      );
    case 'scroll':
      return (
        <div className="pad-result" role="status">
          <LucideIcon name="pad" />
          <strong>{feedback.panel ? t(PANELS[feedback.panel]) : t('Aucun panneau ouvert sur l’ordinateur')}</strong>
          {feedback.panel ? <small>{t('Défilement sur l’ordinateur')}</small> : null}
        </div>
      );
    case 'notice':
      return (
        <div className="pad-result" role="status">
          <strong>{t(feedback.text)}</strong>
        </div>
      );
  }
}
