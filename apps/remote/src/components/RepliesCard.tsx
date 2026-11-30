import { useLanguage } from '@scrollkit/ui/react';
import { send } from '../commands';
import { useRemote } from '../store';

/** Replies panel of the desktop player (separate from fullscreen on-screen comments). */
export function RepliesCard() {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const command = (name: string) => ({ 'data-command': name, disabled: !playable, onClick: () => void send(name) });
  return (
    <section className="card replies-card" aria-label={t('Réponses dans le lecteur')}>
      <div className="module-heading">
        <h2>{t('Réponses dans le lecteur')}</h2>
      </div>
      <p className="section-help">
        {t('Panneau de réponses et défilement auto dans le lecteur ; indépendants des commentaires superposés en plein écran.')}
      </p>
      <div className="reply-controls">
        <button type="button" aria-pressed={state?.replies === true} {...command('replies')}>
          <span>{t('Réponses')}</span>
          <small className="reply-toggle-label">{t(state?.replies ? 'Masquer' : 'Afficher')}</small>
        </button>
        <button type="button" aria-label={t('Remonter dans les réponses')} {...command('replies-up')}>
          <svg aria-hidden="true">
            <use href="#arrow-up" />
          </svg>
          <small>{t('Haut')}</small>
        </button>
        <button type="button" aria-label={t('Descendre dans les réponses')} {...command('replies-down')}>
          <svg aria-hidden="true">
            <use href="#arrow-down" />
          </svg>
          <small>{t('Bas')}</small>
        </button>
        <button type="button" aria-pressed={state?.autoReplies === true} {...command('replies-auto')}>
          <span className="switch-dot" aria-hidden="true" />
          <span>{t('Défilement auto')}</span>
        </button>
      </div>
    </section>
  );
}
