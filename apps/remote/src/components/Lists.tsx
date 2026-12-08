import type { RemoteHistoryItem, UpNextSource } from '@scrollkit/protocol';
import type { IconName } from '@scrollkit/ui';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { send } from '../commands';
import { formatTime } from '../playback';
import { useRemote } from '../store';
import { DiscoverBar } from './DiscoverBar';
import { Poster } from './NowPlaying';

export type ListTab = 'up-next' | 'history';

const MARKS: readonly (readonly ['like' | 'repost' | 'bookmark', IconName, string])[] = [
  ['like', 'like', 'Aimé'],
  ['repost', 'repost', 'Reposté'],
  ['bookmark', 'bookmark', 'Enregistré'],
];

const SOURCES: Record<UpNextSource, string> = {
  home: 'Fil Pour vous · X',
  page: 'Suite de la page X',
  related: 'Vidéos liées',
  search: 'Recherche « {topic} »',
  shuffle: 'Découverte',
};

/** One video of a list: poster with its length, author, text, and the reader's marks. A tap plays it. */
function VideoRow({ item, meta }: { item: RemoteHistoryItem; meta?: string }) {
  const { t } = useLanguage();
  const playable = useRemote(store => store.playable);
  const name = item.name || (item.author ? `@${item.author}` : t('Vidéo'));
  return (
    <li>
      <button
        type="button"
        className="history-item"
        aria-current={item.current ? 'true' : undefined}
        disabled={!playable || !item.available || item.current}
        onClick={() => void send('history-play', { key: item.key })}
      >
        <span className="row-poster">
          <Poster src={item.poster} className="row-image" />
          {item.duration ? <span className="row-duration">{formatTime(item.duration)}</span> : null}
          {item.current ? (
            <span className="row-playing" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : null}
        </span>
        <span className="row-body">
          <span className="row-head">
            <strong>{name}</strong>
            {meta ? <time>{meta}</time> : null}
          </span>
          <span className="row-text">{item.text || t('Vidéo')}</span>
          <span className="row-meta">
            {item.current ? <span className="row-now">{t('En lecture')}</span> : null}
            {!item.available && !item.current ? <span>{t('Plus dans le fil')}</span> : null}
            {MARKS.filter(([mark]) => item[mark]).map(([mark, icon, label]) => (
              <span key={mark} className="row-mark" data-action={mark}>
                <LucideIcon name={icon} />
                <span className="visually-hidden">{t(label)}</span>
              </span>
            ))}
          </span>
        </span>
      </button>
    </li>
  );
}

function Skeletons({ count }: { count: number }) {
  return (
    <ul className="video-list" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders.
        <li key={index} className="row-skeleton">
          <span className="row-poster skeleton" />
          <span className="row-body">
            <span className="skeleton-line short" />
            <span className="skeleton-line" />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The videos the computer plays next, from the feed X chose (recommendations, search or shuffle). */
function UpNext({ discover }: { discover: boolean }) {
  const { t } = useLanguage();
  const upNext = useRemote(store => store.state?.upNext ?? null);
  const autoNext = useRemote(store => store.state?.autoNext === true);
  const playable = useRemote(store => store.playable);
  const items = upNext?.items ?? [];
  const title = upNext ? t(SOURCES[upNext.source], { topic: upNext.topic }) : t('À suivre');
  return (
    <section className="list-section" aria-labelledby="up-next-title">
      {discover ? <DiscoverBar /> : null}
      <div className="list-head">
        <h2 id="up-next-title">{title}</h2>
        <button
          type="button"
          role="switch"
          aria-checked={autoNext}
          className="mini-switch"
          data-command="auto-next"
          disabled={!playable}
          onClick={() => void send('auto-next')}
        >
          <span>{t('Lecture continue')}</span>
          <span className="switch" aria-hidden="true" />
        </button>
      </div>
      {items.length ? (
        <ul id="phone-up-next" className="video-list">
          {items.map(item => (
            <VideoRow key={item.key} item={item} />
          ))}
        </ul>
      ) : upNext?.phase === 'loading' || (!upNext && playable) ? (
        <Skeletons count={4} />
      ) : (
        <p className="list-empty">
          {t(
            upNext?.phase === 'error' ? 'X n’a pas chargé la suite. Réessaie dans un instant.' : 'Rien à suivre pour le moment.',
          )}
        </p>
      )}
      {items.length && upNext?.phase === 'loading' ? <p className="list-more">{t('Chargement de la suite…')}</p> : null}
      {upNext?.phase === 'end' && items.length ? <p className="list-more">{t('Fin du fil.')}</p> : null}
    </section>
  );
}

/** Videos watched in this session on the computer; a tap plays one again. */
function History() {
  const { language, t } = useLanguage();
  const history = useRemote(store => store.state?.history ?? []);
  const clock = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' });
  return (
    <section className="list-section" aria-labelledby="history-title">
      <div className="list-head">
        <h2 id="history-title">{t('Vidéos vues dans cette session')}</h2>
      </div>
      {history.length ? (
        <ul id="phone-history" className="video-list">
          {history.map(item => (
            <VideoRow key={item.key} item={item} meta={item.at ? clock.format(item.at) : ''} />
          ))}
        </ul>
      ) : (
        <p className="list-empty">{t('Les vidéos que tu regardes apparaîtront ici.')}</p>
      )}
    </section>
  );
}

/** "Up next" and "History" in one view, switched by a segmented control at the top. */
export function Lists({ tab, setTab, discover }: { tab: ListTab; setTab(tab: ListTab): void; discover: boolean }) {
  const { t } = useLanguage();
  return (
    <>
      <div className="segmented view-switch" role="tablist" aria-label={t('Listes de vidéos')}>
        <button
          type="button"
          role="tab"
          id="segment-up-next"
          aria-selected={tab === 'up-next'}
          aria-controls="list-panel"
          onClick={() => setTab('up-next')}
        >
          {t('À suivre')}
        </button>
        <button
          type="button"
          role="tab"
          id="segment-history"
          aria-selected={tab === 'history'}
          aria-controls="list-panel"
          onClick={() => setTab('history')}
        >
          {t('Historique')}
        </button>
      </div>
      <div id="list-panel" role="tabpanel" aria-labelledby={tab === 'history' ? 'segment-history' : 'segment-up-next'}>
        {tab === 'history' ? <History /> : <UpNext discover={discover} />}
      </div>
    </>
  );
}
