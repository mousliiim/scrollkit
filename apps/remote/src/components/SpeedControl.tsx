import { language } from '@scrollkit/i18n';
import { bindHold } from '@scrollkit/ui';
import { useLanguage } from '@scrollkit/ui/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRemote } from '../store';
import { adjustments } from './commands-context';

const SPEED_EDIT_MS = 1250;
/** While a preview is held, it is renewed before the player's 3.5 s lease expires. */
const PREVIEW_RENEW_MS = 1100;
const NORMAL = (100 * 0.75) / 1.75;

const formats = {
  en: new Intl.NumberFormat('en', { maximumFractionDigits: 2 }),
  fr: new Intl.NumberFormat('fr', { maximumFractionDigits: 2 }),
};
const speedLabel = (rate: number) => `${formats[language()].format(rate)}×`;

/** Live speed slider, presets, press-and-hold ½× / 2× and reset to 1×. */
export function SpeedControl() {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const [shown, setShown] = useState({ rate: 1, position: 1 });
  const editingUntil = useRef(0);
  const holding = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const holds = useRef<(HTMLButtonElement | null)[]>([]);
  const range = useRef<HTMLInputElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const rate = state?.rate ?? 1;
  const target = state?.rateTarget ?? rate;

  useEffect(() => {
    if (!holding.current && Date.now() >= editingUntil.current) setShown({ rate, position: target });
  }, [rate, target]);

  useEffect(() => {
    const buttons = holds.current.filter((button): button is HTMLButtonElement => button !== null);
    const release = bindHold(
      buttons,
      button => {
        const preview = Number(button.dataset.previewRate);
        holding.current = setInterval(() => adjustments.queue('speed-preview', preview), PREVIEW_RENEW_MS);
        setShown({ rate: preview, position: range.current?.valueAsNumber ?? 1 });
        adjustments.queue('speed-preview', preview);
      },
      () => {
        clearInterval(holding.current);
        holding.current = undefined;
        editingUntil.current = Date.now() + SPEED_EDIT_MS;
        const position = range.current?.valueAsNumber ?? 1;
        setShown({ rate: position, position });
        adjustments.queue('speed-preview', null);
      },
    );
    return release;
  }, []);

  useEffect(() => {
    if (!playable && holding.current) {
      clearInterval(holding.current);
      holding.current = undefined;
    }
  }, [playable]);

  useLayoutEffect(() => {
    const percent = (100 * (shown.position - 0.25)) / 1.75;
    track.current?.style.setProperty('--speed-start', `${Math.min(NORMAL, percent)}%`);
    track.current?.style.setProperty('--speed-end', `${Math.max(NORMAL, percent)}%`);
  }, [shown.position]);

  const holdButton = (index: 0 | 1, rate: '.5' | '2', label: string, value: string) => (
    <button
      ref={element => {
        holds.current[index] = element;
      }}
      type="button"
      className="speed-hold"
      data-preview-rate={rate}
      aria-label={t(label)}
      title={t(label)}
      disabled={!playable}
    >
      <b>{value}</b>
      <small>{t('Maintenir')}</small>
    </button>
  );

  const preset = (rate: number) => (
    <button
      key={rate}
      type="button"
      className="speed-preset"
      aria-pressed={Math.abs(shown.position - rate) < 0.005}
      disabled={!playable}
      onClick={() => {
        editingUntil.current = Date.now() + SPEED_EDIT_MS;
        setShown({ rate, position: rate });
        adjustments.queue('speed', rate);
      }}
    >
      {speedLabel(rate)}
    </button>
  );

  // In the speed sheet: the current speed (tap: back to 1×), a slider with the usual presets under it, and the
  // press-and-hold buttons that only last while held.
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled block inside the sheet; a fieldset changes the layout.
    <div className="speed-block" role="group" aria-label={t('Vitesse')}>
      <div className="speed-top">
        <button
          type="button"
          className="speed-reset"
          data-command="reset-speed"
          aria-label={t('Remettre la vitesse à 1×')}
          title={t('Remettre la vitesse à 1×')}
          disabled={!playable}
          onClick={() => {
            editingUntil.current = Date.now() + SPEED_EDIT_MS;
            setShown({ rate: 1, position: 1 });
            adjustments.queue('speed', 1);
          }}
        >
          <output id="speed-output" htmlFor="speed-range">
            {speedLabel(shown.rate)}
          </output>
          <small>{t('Toucher pour revenir à 1×')}</small>
        </button>
      </div>
      <div ref={track} className="speed-track" data-rate={shown.rate < 1 ? 'slow' : shown.rate > 1 ? 'fast' : 'normal'}>
        <input
          ref={range}
          type="range"
          id="speed-range"
          min={0.25}
          max={2}
          step={0.05}
          value={shown.position}
          aria-label={t('Vitesse de lecture')}
          aria-valuetext={speedLabel(shown.position)}
          disabled={!playable}
          onChange={event => {
            const next = event.target.valueAsNumber;
            editingUntil.current = Date.now() + SPEED_EDIT_MS;
            setShown({ rate: next, position: next });
            adjustments.queue('speed', next);
          }}
        />
      </div>
      <div className="speed-presets">{[0.5, 0.75, 1, 1.25, 1.5, 2].map(preset)}</div>
      <div className="speed-holds">
        {holdButton(0, '.5', 'Maintenir pour ralentir à 0,5×', '½×')}
        {holdButton(1, '2', 'Maintenir pour accélérer à 2×', '2×')}
      </div>
    </div>
  );
}
