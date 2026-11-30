import type { RemoteHistoryItem } from '@scrollkit/protocol';
import { useLanguage } from '@scrollkit/ui/react';
import { send } from '../commands';
import { useRemote } from '../store';

const ACTIONS = [
  ['like', '#heart', 'Aimé'],
  ['repost', '#repost', 'Reposté'],
  ['bookmark', '#bookmark', 'Enregistré'],
] as const;

function HistoryRow({ item, language }: { item: RemoteHistoryItem; language: string }) {
  const { t } = useLanguage();
  const { playable } = useRemote();
  const time = item.at ? new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(item.at) : '';
  return (
    <li>
      <button
        type="button"
        className="history-item"
        aria-current={item.current ? 'true' : undefined}
        disabled={!playable || !item.available || item.current}
        onClick={() => void send('history-play', { key: item.key })}
      >
        <span className="history-thumb">{item.poster ? <img src={item.poster} alt="" loading="lazy" /> : null}</span>
        <span className="history-body">
          <span className="history-head">
            <strong>{item.name || (item.author ? `@${item.author}` : t('Vidéo'))}</strong>
            <time>{time}</time>
          </span>
          <span className="history-text">{item.text}</span>
          <span className="history-meta">
            {item.current ? <span className="history-now">{t('En lecture')}</span> : null}
            {!item.available && !item.current ? <span>{t('Plus dans le fil')}</span> : null}
            {ACTIONS.filter(([name]) => item[name]).map(([name, icon, label]) => (
              <span key={name} className="history-action-wrap">
                <svg className="history-action" data-action={name} aria-hidden="true">
                  <use href={icon} />
                </svg>
                <span className="visually-hidden">{t(label)}</span>
              </span>
            ))}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Videos watched in this session on the computer; a tap plays one again. */
export function HistoryCard() {
  const { language, t } = useLanguage();
  const history = useRemote(store => store.state?.history ?? []);
  return (
    <section className="card history-card" aria-labelledby="history-title">
      <div className="history-title">
        <h2 id="history-title">{t('Historique')}</h2>
        <span>{t('Vidéos vues dans cette session')}</span>
      </div>
      {history.length ? (
        <ul id="phone-history" className="history-list">
          {history.map(item => (
            <HistoryRow key={item.key} item={item} language={language} />
          ))}
        </ul>
      ) : (
        <p className="history-empty">{t('Les vidéos que tu regardes apparaîtront ici.')}</p>
      )}
    </section>
  );
}
