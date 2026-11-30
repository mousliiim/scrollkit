import { language } from '@scrollkit/i18n';
import { COMMENT_SETTINGS, type CommentSetting } from '@scrollkit/protocol';
import { Dialog, useLanguage } from '@scrollkit/ui/react';
import { useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { useRemote } from '../store';
import { adjustments } from './commands-context';

const SETTINGS_EDIT_MS = 1800;
const percent = (value: number) =>
  new Intl.NumberFormat(language(), { style: 'percent', maximumFractionDigits: 0 }).format(value / 100);
const speed = (value: number) => `${new Intl.NumberFormat(language(), { maximumFractionDigits: 2 }).format(value / 100)}×`;

interface RangeSettingProps {
  id: CommentSetting;
  label: string;
  description: string;
  value: number;
  format: (value: number) => string;
  disabled: boolean;
  onChange(value: number): void;
}

function RangeSetting({ id, label, description, value, format, disabled, onChange }: RangeSettingProps) {
  const { t } = useLanguage();
  const [minimum, maximum] = COMMENT_SETTINGS[id];
  return (
    <div className="range-setting">
      <div>
        <label htmlFor={id}>{t(label)}</label>
        <output id={`${id}-output`} htmlFor={id}>
          {format(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={minimum}
        max={maximum}
        step={5}
        value={value}
        aria-label={t(description)}
        aria-valuetext={format(value)}
        disabled={disabled}
        onChange={event => onChange(event.target.valueAsNumber)}
      />
    </div>
  );
}

function SettingIcon({ href }: { href: string }) {
  return (
    <span className="setting-icon" aria-hidden="true">
      <svg aria-hidden="true">
        <use href={href} />
      </svg>
    </span>
  );
}

interface SwitchRowProps {
  command: string;
  icon: string;
  title: string;
  hint: string;
  on: boolean;
  disabled: boolean;
}

/** One setting per row: icon, what it does in plain words, and a switch. */
function SwitchRow({ command, icon, title, hint, on, disabled }: SwitchRowProps) {
  const { t } = useLanguage();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className="setting-row"
      data-command={command}
      disabled={disabled}
      onClick={() => void send(command, {}, { dialog: 'playback' })}
    >
      <SettingIcon href={icon} />
      <span className="setting-text">
        <strong>{t(title)}</strong>
        <small>{t(hint)}</small>
      </span>
      <span className="switch" aria-hidden="true" />
    </button>
  );
}

/** Fullscreen, framing, on-screen comments, auto-next and captions of the desktop player. */
export function DisplayDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const feedback = useFeedback(store => store.playbackFeedback);
  const [values, setValues] = useState({ 'comment-size': 100, 'comment-transparency': 30, 'comment-speed': 75 });
  const editingUntil = useRef(0);
  const size = state?.fullscreenCommentSize ?? 100;
  const transparency = state?.fullscreenCommentTransparency ?? 30;
  const commentSpeed = state?.fullscreenCommentSpeed ?? 75;
  useEffect(() => {
    if (Date.now() >= editingUntil.current) {
      setValues({ 'comment-size': size, 'comment-transparency': transparency, 'comment-speed': commentSpeed });
    }
  }, [size, transparency, commentSpeed]);

  const change = (name: CommentSetting, value: number) => {
    editingUntil.current = Date.now() + SETTINGS_EDIT_MS;
    setValues(current => ({ ...current, [name]: value }));
    adjustments.queue(name, value);
  };
  const command = (name: string, pressed?: boolean) => ({
    'data-command': name,
    ...(pressed !== undefined && { 'aria-pressed': pressed }),
    disabled: !playable,
    onClick: () => void send(name, {}, { dialog: 'playback' }),
  });
  const fullscreen = state?.fullscreen === true;
  const comments = state?.fullscreenComments === true;
  const captionsAvailable = state?.captionsAvailable === true;
  const message = state?.fullscreenFailed ? 'Le plein écran est indisponible.' : feedback;

  return (
    <Dialog id="playback-dialog" className="card remote-dialog" labelledBy="playback-title" open={open} onClose={onClose}>
      <div className="module-heading">
        <h2 id="playback-title">{t('Réglages d’affichage')}</h2>
        <form method="dialog">
          {/* biome-ignore lint/a11y/noAutofocus: a modal dialog moves focus to its close button when it opens. */}
          <button type="submit" aria-label={t('Fermer')} autoFocus>
            <svg aria-hidden="true">
              <use href="#close" />
            </svg>
          </button>
        </form>
      </div>
      <div className="dialog-body">
        <p className="dialog-intro">{t('Ces réglages changent le lecteur sur ton ordinateur.')}</p>
        <section className="setting-section" aria-labelledby="setting-screen">
          <h3 id="setting-screen">{t('Écran de l’ordinateur')}</h3>
          <SwitchRow
            command="fullscreen"
            icon="#fullscreen-icon"
            title="Plein écran"
            hint="Le lecteur occupe tout l’écran de l’ordinateur."
            on={fullscreen}
            disabled={!playable}
          />
          <div className="setting-row setting-static">
            <SettingIcon href="#image-settings" />
            <span className="setting-text">
              <strong>{t('Cadrage')}</strong>
              <small>{t('Remplir l’écran coupe un peu les bords.')}</small>
            </span>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: two choices of one setting; a fieldset changes the layout. */}
          <div className="segmented" role="group" aria-label={t('Cadrage de la vidéo')}>
            <button type="button" {...command('fit', state?.fit !== 'fill')}>
              {t('Image entière')}
            </button>
            <button type="button" {...command('fill', state?.fit === 'fill')}>
              {t('Remplir l’écran')}
            </button>
          </div>
        </section>
        <section className="setting-section" aria-labelledby="setting-comments">
          <h3 id="setting-comments">{t('Commentaires sur la vidéo')}</h3>
          <SwitchRow
            command="fullscreen-comments"
            icon="#comment-icon"
            title="Afficher les commentaires"
            hint="Les réponses défilent sur la vidéo, en plein écran et sur la TV."
            on={comments}
            disabled={!playable}
          />
          {comments ? (
            <>
              <SwitchRow
                command="fullscreen-comments-pause"
                icon="#pause"
                title="Mettre en pause"
                hint="Garde le commentaire affiché."
                on={state?.fullscreenCommentsPaused === true}
                disabled={!playable || !(fullscreen || state?.screenConnected)}
              />
              <div className="range-group">
                <RangeSetting
                  id="comment-size"
                  label="Taille de la carte"
                  description="Taille de la carte des commentaires"
                  value={values['comment-size']}
                  format={percent}
                  disabled={!playable}
                  onChange={value => change('comment-size', value)}
                />
                <RangeSetting
                  id="comment-transparency"
                  label="Transparence"
                  description="Transparence de la carte des commentaires"
                  value={values['comment-transparency']}
                  format={percent}
                  disabled={!playable}
                  onChange={value => change('comment-transparency', value)}
                />
                <RangeSetting
                  id="comment-speed"
                  label="Vitesse des commentaires"
                  description="Vitesse d’affichage des commentaires"
                  value={values['comment-speed']}
                  format={speed}
                  disabled={!playable}
                  onChange={value => change('comment-speed', value)}
                />
              </div>
            </>
          ) : null}
        </section>
        <section className="setting-section" aria-labelledby="setting-playback">
          <h3 id="setting-playback">{t('Lecture')}</h3>
          <SwitchRow
            command="auto-next"
            icon="#autonext-icon"
            title="Vidéo suivante automatiquement"
            hint="À la fin d’une vidéo, la suivante démarre."
            on={state?.autoNext === true}
            disabled={!playable}
          />
          <SwitchRow
            command="captions"
            icon="#captions-icon"
            title="Sous-titres"
            hint={captionsAvailable ? 'Affiche les sous-titres de la vidéo.' : 'Pas de sous-titres pour cette vidéo.'}
            on={captionsAvailable && state?.captions === true}
            disabled={!playable || !captionsAvailable}
          />
        </section>
        <p id="playback-feedback" className="feedback" role="status" hidden={!message}>
          {t(message)}
        </p>
      </div>
    </Dialog>
  );
}
