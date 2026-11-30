import { useLanguage } from '@scrollkit/ui/react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useRemote } from '../store';
import { adjustments } from './commands-context';
import { SpeedControl } from './SpeedControl';

/** A slider keeps the user's value this long before following the player's state again. */
const VOLUME_EDIT_MS = 1250;

function VolumeControl() {
  const { language, t } = useLanguage();
  const { playable, state } = useRemote();
  const [value, setValue] = useState(100);
  const editingUntil = useRef(0);
  const reported = Math.round((state?.volume ?? 1) * 100);
  useEffect(() => {
    if (Date.now() >= editingUntil.current) setValue(reported);
  }, [reported]);
  const muted = state?.muted === true;
  // A column on the right of the pad, under the right thumb: level, vertical slider (louder upwards), mute.
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled block inside the remote card; a fieldset changes the layout.
    <div className="audio-controls side-column" role="group" aria-label={t('Volume')}>
      <output className="side-value" htmlFor="remote-volume">
        <b>{muted ? '0' : value}</b>
        <small>{t('Volume')}</small>
      </output>
      <div className="vertical-slider">
        <input
          id="remote-volume"
          type="range"
          min={0}
          max={100}
          step={1}
          value={value}
          aria-label={t('Volume')}
          aria-orientation="vertical"
          aria-valuetext={new Intl.NumberFormat(language, { style: 'percent' }).format(value / 100)}
          disabled={!playable}
          style={{ '--volume': `${muted ? 0 : value}%` } as CSSProperties}
          onChange={event => {
            const next = event.target.valueAsNumber;
            editingUntil.current = Date.now() + VOLUME_EDIT_MS;
            setValue(next);
            adjustments.queue('volume', next / 100);
          }}
        />
      </div>
      <button
        type="button"
        className="square-button"
        data-command="toggle-mute"
        aria-pressed={muted}
        aria-label={t(muted ? 'Rétablir le son' : 'Couper le son')}
        title={t(muted ? 'Rétablir le son' : 'Couper le son')}
        disabled={!playable}
        onClick={() => void send('toggle-mute')}
      >
        <svg aria-hidden="true">
          <use href={muted ? '#muted-icon' : '#sound-icon'} />
        </svg>
      </button>
    </div>
  );
}

/** Display of the desktop player, in plain words under the pad; the full settings stay one tap away. */
function DisplayRow({ onSettings }: { onSettings(): void }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const toggle = (name: string, pressed: boolean, icon: string, label: string) => (
    <button
      type="button"
      data-command={name}
      aria-pressed={pressed}
      disabled={!playable}
      onClick={() => void send(name, {}, { dialog: 'playback' })}
    >
      <svg aria-hidden="true">
        <use href={icon} />
      </svg>
      <span>{t(label)}</span>
    </button>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of toggles; a fieldset changes the layout.
    <div className="display-row" role="group" aria-labelledby="display-row-title">
      <h2 id="display-row-title" className="visually-hidden">
        {t('Affichage')}
      </h2>
      {toggle('fullscreen', state?.fullscreen === true, '#fullscreen-icon', 'Plein écran')}
      {toggle('fullscreen-comments', state?.fullscreenComments === true, '#comment-icon', 'Commentaires')}
      {toggle('auto-next', state?.autoNext === true, '#autonext-icon', 'Suivante auto')}
      <button
        type="button"
        id="open-playback"
        aria-haspopup="dialog"
        aria-label={t('Réglages d’affichage')}
        title={t('Réglages d’affichage')}
        onClick={onSettings}
      >
        <svg aria-hidden="true">
          <use href="#settings-icon" />
        </svg>
        <span>{t('Réglages')}</span>
      </button>
    </div>
  );
}

/**
 * The remote itself: a directional pad like a TV remote (up/down change video in the vertical feed, left/right
 * seek five seconds, the center plays or pauses), speed on its left and volume on its right where the thumbs
 * rest, then the display toggles.
 */
export function PlaybackControls({ onSettings }: { onSettings(): void }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const paused = state?.paused !== false;
  const command = (name: string, label: string) => ({
    'data-command': name,
    'aria-label': t(label),
    title: t(label),
    disabled: !playable,
    onClick: () => void send(name),
  });
  return (
    <section className="card remote-pad" aria-label={t('Lecture')}>
      <div className="pad-layout">
        <SpeedControl />
        <div className="dpad-area">
          {/* biome-ignore lint/a11y/useSemanticElements: a directional pad laid out on a grid, not a form group. */}
          <div className="dpad" role="group" aria-label={t('Navigation')}>
            <button type="button" className="dpad-key dpad-up" {...command('previous', 'Vidéo précédente')}>
              <svg aria-hidden="true">
                <use href="#chevron-up" />
              </svg>
              <span>{t('Précédente')}</span>
            </button>
            <button type="button" className="dpad-key dpad-left" {...command('rewind', 'Reculer de 5 secondes')}>
              <svg aria-hidden="true">
                <use href="#rewind-icon" />
              </svg>
              <span>−5 s</span>
            </button>
            <button
              type="button"
              className="dpad-center primary"
              {...command('toggle-play', paused ? 'Lire' : 'Pause')}
              aria-label={t(paused ? 'Lire' : 'Pause')}
            >
              <svg aria-hidden="true">
                <use href={paused ? '#play' : '#pause'} />
              </svg>
              <span className="play-label">{t(paused ? 'Lire' : 'Pause')}</span>
            </button>
            <button type="button" className="dpad-key dpad-right" {...command('forward', 'Avancer de 5 secondes')}>
              <svg aria-hidden="true">
                <use href="#forward-icon" />
              </svg>
              <span>+5 s</span>
            </button>
            <button type="button" className="dpad-key dpad-down" {...command('next', 'Vidéo suivante')}>
              <svg aria-hidden="true">
                <use href="#chevron-down" />
              </svg>
              <span>{t('Suivante')}</span>
            </button>
          </div>
        </div>
        <VolumeControl />
      </div>
      <DisplayRow onSettings={onSettings} />
    </section>
  );
}
