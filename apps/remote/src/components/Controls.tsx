import { language } from '@scrollkit/i18n';
import type { IconName } from '@scrollkit/ui';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useRemote } from '../store';
import { adjustments } from './commands-context';
import { Slider } from './Slider';

/** A slider keeps the user's value this long before following the player's state again. */
const VOLUME_EDIT_MS = 1250;

export const speedLabel = (rate: number) => `${new Intl.NumberFormat(language(), { maximumFractionDigits: 2 }).format(rate)}×`;

/** Volume of the computer (or of the screen that took the sound): mute button and a slider. */
export function Volume() {
  const { language: current, t } = useLanguage();
  const { playable, state } = useRemote();
  const [value, setValue] = useState(100);
  const editingUntil = useRef(0);
  const reported = Math.round((state?.volume ?? 1) * 100);
  useEffect(() => {
    if (Date.now() >= editingUntil.current) setValue(reported);
  }, [reported]);
  const muted = state?.muted === true;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled row of controls; a fieldset changes the layout.
    <div className="volume" role="group" aria-label={t('Volume')}>
      <button
        type="button"
        className="icon-button"
        data-command="toggle-mute"
        aria-pressed={muted}
        aria-label={t(muted ? 'Rétablir le son' : 'Couper le son')}
        title={t(muted ? 'Rétablir le son' : 'Couper le son')}
        disabled={!playable}
        onClick={() => void send('toggle-mute')}
      >
        <LucideIcon name={muted ? 'mute' : 'volume'} />
      </button>
      <Slider
        id="remote-volume"
        className="volume-slider"
        label={t('Volume')}
        value={muted ? 0 : value}
        min={0}
        max={100}
        step={5}
        valueText={new Intl.NumberFormat(current, { style: 'percent' }).format((muted ? 0 : value) / 100)}
        disabled={!playable}
        onInput={next => {
          const rounded = Math.round(next);
          editingUntil.current = Date.now() + VOLUME_EDIT_MS;
          setValue(rounded);
          adjustments.queue('volume', rounded / 100);
        }}
        onCommit={() => {
          editingUntil.current = Date.now() + VOLUME_EDIT_MS;
        }}
      />
    </div>
  );
}

interface KeyProps {
  command: string;
  label: string;
  icon: IconName;
  text?: string;
  className: string;
}

/**
 * The buttons of the remote, sized for a thumb: previous and next video as wide bars (the feed is vertical), the
 * five-second jumps on each side of a large play button, then speed and volume.
 */
export function Controls({ onSpeed }: { onSpeed(): void }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const paused = state?.paused !== false;
  const rate = state?.rateTarget ?? 1;
  const key = ({ command, label, icon, text, className }: KeyProps) => (
    <button
      type="button"
      className={className}
      data-command={command}
      aria-label={t(label)}
      title={t(label)}
      disabled={!playable}
      onClick={() => void send(command)}
    >
      <LucideIcon name={icon} />
      {text ? <span>{text}</span> : null}
    </button>
  );
  return (
    <div className="controls" id="controls">
      {/* biome-ignore lint/a11y/useSemanticElements: a pad of buttons laid out on a grid, not a form group. */}
      <div className="pad-keys" role="group" aria-label={t('Lecture')}>
        {key({ command: 'previous', label: 'Vidéo précédente', icon: 'up', text: t('Précédente'), className: 'key key-wide' })}
        {key({ command: 'rewind', label: 'Reculer de 5 secondes', icon: 'reset', text: '−5 s', className: 'key' })}
        <button
          type="button"
          className="key key-play"
          data-command="toggle-play"
          aria-label={t(paused ? 'Lire' : 'Pause')}
          title={t(paused ? 'Lire' : 'Pause')}
          disabled={!playable}
          onClick={() => void send('toggle-play')}
        >
          <LucideIcon name={paused ? 'play' : 'pause'} />
          <span>{t(paused ? 'Lire' : 'Pause')}</span>
        </button>
        {key({ command: 'forward', label: 'Avancer de 5 secondes', icon: 'forward', text: '+5 s', className: 'key' })}
        {key({ command: 'next', label: 'Vidéo suivante', icon: 'down', text: t('Suivante'), className: 'key key-wide' })}
      </div>
      <div className="controls-foot">
        <button
          type="button"
          id="open-speed"
          className="speed-chip"
          data-rate={rate < 1 ? 'slow' : rate > 1 ? 'fast' : 'normal'}
          aria-haspopup="dialog"
          aria-label={`${t('Vitesse de lecture')} : ${speedLabel(rate)}`}
          disabled={!playable}
          onClick={onSpeed}
        >
          <b>{speedLabel(rate)}</b>
          <small>{t('Vitesse')}</small>
        </button>
        <Volume />
      </div>
    </div>
  );
}
