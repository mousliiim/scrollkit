/** Speed flyout: live dial, presets, press-and-hold ½× / 2×, and A–B loop controls. */
import { MAX_RATE, MIN_RATE, normalizeRate } from '@scrollkit/core';
import { attribute, text } from '@scrollkit/i18n/dom';
import { bindHold, icon } from '@scrollkit/ui';
import { rateLabel } from './markup';

const PRESETS = [MIN_RATE, 0.5, 0.75, 1, 1.5, MAX_RATE];

export const speedPanel = `
  <div class="speed-header">
    <div class="speed-display">
      <span class="speed-mode">Normal speed</span>
      <span class="speed-value" aria-label="Current playback speed">1×</span>
    </div>
    <button type="button" class="button speed-reset" data-action="speed" data-value="1" aria-label="Reset playback speed" title="Back to 1×">${icon('reset')}</button>
  </div>
  <div class="speed-dial">
    <div class="speed-notches" aria-hidden="true"></div>
    <input class="speed-range" type="range" min="${MIN_RATE}" max="${MAX_RATE}" step=".01" value="1" autofocus aria-label="Playback speed">
  </div>
  <div class="rate-choices" aria-label="Speed presets">
    ${PRESETS.map(rate => `<button type="button" class="button" data-action="speed" data-value="${rate}" aria-pressed="${rate === 1}">${rateLabel(rate)}</button>`).join('')}
  </div>
  <div class="speed-holds" aria-label="Hold to temporarily change speed">
    <button type="button" class="button" data-hold-rate="0.5" aria-label="Hold for half speed">${icon('turtle')}<span>Hold ½×</span></button>
    <button type="button" class="button" data-hold-rate="2" aria-label="Hold for double speed">${icon('rabbit')}<span>Hold 2×</span></button>
  </div>
  <div class="flyout-row loop-heading"><p class="flyout-heading">Loop a section</p>
    <button type="button" class="button" data-action="loop-clear" aria-label="Clear loop" title="Clear loop">${icon('reset')}</button>
  </div>
  <div class="loop-choices">
    <button type="button" class="button" data-action="loop-start"><span>A</span><span>Set start</span></button>
    <button type="button" class="button" data-action="loop-end"><span>B</span><span>Set end</span></button>
  </div>
`;

export interface SpeedControls {
  setTarget(rate: number): void;
  setActual(rate: number): void;
}

const required = <T>(value: T | null, name: string): T => {
  if (value === null) throw new Error(`Player markup is missing ${name}.`);
  return value;
};

export function createSpeedControls(
  root: ShadowRoot,
  adjust: (rate: number) => void,
  preview: (rate?: number) => void,
): SpeedControls {
  const panel = required(root.querySelector<HTMLElement>('#menu-speed'), '#menu-speed');
  const range = required(panel.querySelector<HTMLInputElement>('.speed-range'), '.speed-range');
  const readout = required(panel.querySelector<HTMLElement>('.speed-value'), '.speed-value');
  const mode = required(panel.querySelector<HTMLElement>('.speed-mode'), '.speed-mode');
  const dial = required(panel.querySelector<HTMLElement>('.speed-dial'), '.speed-dial');
  for (const button of panel.querySelectorAll<HTMLElement>('[data-action="speed"][aria-pressed]')) {
    text(button, () => rateLabel(Number(button.dataset.value)));
  }
  const normal = (100 * (1 - MIN_RATE)) / (MAX_RATE - MIN_RATE);
  dial.style.setProperty('--speed-normal', `${normal}%`);

  function setTarget(rate: number): void {
    const percent = (100 * (rate - MIN_RATE)) / (MAX_RATE - MIN_RATE);
    range.value = String(rate);
    attribute(range, 'aria-valuetext', () => rateLabel(rate));
    dial.style.setProperty('--speed-start', `${Math.min(normal, percent)}%`);
    dial.style.setProperty('--speed-end', `${Math.max(normal, percent)}%`);
    dial.dataset.rate = rate < 1 ? 'slow' : rate > 1 ? 'fast' : 'normal';
  }

  function setActual(rate: number): void {
    text(readout, () => rateLabel(normalizeRate(rate)));
    text(mode, rate < 1 ? 'Slow motion' : rate > 1 ? 'Fast forward' : 'Normal speed');
  }

  const release = bindHold(
    panel.querySelectorAll<HTMLElement>('[data-hold-rate]'),
    button => preview(Number(button.dataset.holdRate)),
    () => preview(),
  );
  range.addEventListener('input', () => adjust(range.valueAsNumber));
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') release();
  });

  setTarget(1);
  return { setTarget, setActual };
}
