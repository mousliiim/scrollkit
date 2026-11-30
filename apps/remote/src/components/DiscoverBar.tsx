import { MAX_TOPIC_LENGTH } from '@scrollkit/protocol';
import { useLanguage } from '@scrollkit/ui/react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { useRemote } from '../store';

/** A discovery request without confirmation after this long is reported as lost. */
const CONFIRMATION_TIMEOUT_MS = 10000;

const MESSAGES = (search: boolean) => ({
  loading: search ? 'Recherche « {topic} » sur X…' : 'Recherche de vidéos inédites…',
  ready: search ? 'Fil « {topic} » lancé sur l’ordinateur.' : 'Nouveau fil lancé sur l’ordinateur.',
  empty: search ? 'Aucune nouvelle vidéo pour « {topic} ».' : 'Aucune nouvelle vidéo pour le moment.',
  error: 'X n’a pas chargé la recherche. Réessaie dans un instant.',
});

/** Topic search and shuffle, with the progress reported by the desktop player. */
export function DiscoverBar() {
  const { t } = useLanguage();
  const { available, paired, state } = useRemote();
  const { discovery: pending, discoverySending, set } = useFeedback();
  const [topic, setTopic] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const reported = state?.discovery ?? null;

  useEffect(() => {
    if (!paired) set({ discovery: undefined });
  }, [paired, set]);
  useEffect(() => {
    if (pending && reported?.id === pending.id) set({ discovery: undefined });
  }, [pending, reported?.id, set]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(
      () => set({ discovery: undefined, notice: 'Le lecteur n’a pas confirmé la demande. Réessaie.' }),
      Math.max(0, pending.started + CONFIRMATION_TIMEOUT_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pending, set]);

  const current = pending ? { ...pending, phase: 'loading' as const } : reported;
  const phase = current?.phase ?? '';
  const message = available && current ? (MESSAGES(current.command === 'search')[current.phase] ?? '') : '';

  async function search(event: FormEvent) {
    event.preventDefault();
    const subject = topic.trim();
    if (!subject) return;
    await send('search', { topic: subject });
    if (input.current?.value.trim() === subject) input.current.blur();
  }

  // On the remote view, above everything: one search field anyone recognizes, and a shuffle button next to it.
  return (
    <section className="discover-bar" aria-labelledby="discover-title">
      <h2 id="discover-title" className="visually-hidden">
        {t('Découvrir')}
      </h2>
      <div className="discover-row">
        <form id="search" className="search-pill" onSubmit={search}>
          <svg className="search-lead" aria-hidden="true">
            <use href="#search-icon" />
          </svg>
          <label className="visually-hidden" htmlFor="topic">
            {t('Chercher des vidéos sur un thème')}
          </label>
          <input
            ref={input}
            id="topic"
            name="topic"
            type="search"
            maxLength={MAX_TOPIC_LENGTH}
            placeholder={t('Un thème : foot, cuisine, chats…')}
            enterKeyHint="search"
            autoComplete="off"
            required
            disabled={!available}
            value={topic}
            onChange={event => setTopic(event.target.value)}
          />
          <button
            type="submit"
            className="primary"
            aria-label={t('Chercher des vidéos')}
            title={t('Chercher des vidéos')}
            hidden={!topic.trim()}
            disabled={!available || discoverySending}
          >
            <svg aria-hidden="true">
              <use href="#arrow-right" />
            </svg>
          </button>
        </form>
        <button
          type="button"
          id="shuffle"
          aria-label={t('Au hasard')}
          title={t('Au hasard')}
          disabled={!available || discoverySending}
          onClick={() => void send('shuffle')}
        >
          <svg aria-hidden="true">
            <use href="#shuffle-icon" />
          </svg>
        </button>
      </div>
      <p id="discover-status" className="feedback" role="status" data-phase={phase} hidden={!message}>
        {message ? t(message, { topic: current?.command === 'search' ? current.topic : undefined }) : ''}
      </p>
    </section>
  );
}
