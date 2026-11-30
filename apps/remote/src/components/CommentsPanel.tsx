import type { RemoteComment } from '@scrollkit/protocol';
import { useLanguage } from '@scrollkit/ui/react';
import { useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { useRemote } from '../store';

const PHASE_MESSAGES: Record<string, string> = {
  loading: 'Chargement des réponses…',
  empty: 'Aucune réponse à afficher.',
  error: 'Impossible de charger les réponses depuis X.',
};

function CommentList({ items }: { items: RemoteComment[] }) {
  return (
    <ol id="phone-comments">
      {items.map(reply => (
        <li key={reply.id} data-nested={reply.nested ? '' : undefined}>
          <span className="comment-avatar" aria-hidden="true">
            {(reply.name || reply.author || '?').slice(0, 1).toUpperCase()}
          </span>
          <div>
            <p className="comment-author">
              <strong>{reply.name || (reply.author ? `@${reply.author}` : '')}</strong>
              {reply.name && reply.author ? <small>@{reply.author}</small> : null}
            </p>
            <p>{reply.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * Replies of the current post, read on the phone. Pages accumulate while the post stays the same;
 * the player keeps loading replies only while a phone shows this panel.
 */
export function CommentsPanel({ open }: { open: boolean }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const feedback = useFeedback(store => store.commentsFeedback);
  const [items, setItems] = useState<RemoteComment[]>([]);
  const owner = useRef<string | undefined>(undefined);
  const scroller = useRef<HTMLElement>(null);
  const postId = state?.post?.id;
  const comments = state?.comments ?? null;
  const matching = comments && postId && comments.id === postId ? comments : null;

  useEffect(() => {
    if (!open) {
      owner.current = undefined;
      return;
    }
    if (owner.current !== postId) {
      owner.current = postId;
      setItems([]);
      if (scroller.current) scroller.current.scrollTop = 0;
    }
  }, [open, postId]);

  useEffect(() => {
    if (!open || !matching) return;
    setItems(current => {
      const known = new Set(current.map(reply => reply.id));
      const fresh = matching.items.filter(reply => !known.has(reply.id));
      return fresh.length ? [...current, ...fresh] : current;
    });
  }, [open, matching]);

  const phase = matching ? matching.phase : 'loading';
  const message = !playable ? 'Ouvre le lecteur ScrollKit sur ton ordinateur.' : (PHASE_MESSAGES[phase] ?? '');
  return (
    <section id="comments-panel" className="card comments-card" aria-labelledby="comments-title">
      <div className="module-heading">
        <h2 id="comments-title">{t('Commentaires')}</h2>
        {state?.post?.author ? <span className="module-meta">@{state.post.author}</span> : null}
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the scrollable list must be keyboard scrollable. */}
      <section ref={scroller} className="comments-scroll" tabIndex={0} aria-label={t('Commentaires')}>
        <CommentList items={items} />
        <p id="comments-feedback" role="status">
          {t(feedback || message)}
        </p>
        <button
          type="button"
          data-command="phone-replies-more"
          hidden={!matching || (!matching.more && phase !== 'error')}
          disabled={!playable || phase === 'loading'}
          onClick={() => void send('phone-replies-more', {}, { dialog: 'comments' })}
        >
          {t(phase === 'error' ? 'Réessayer' : 'Afficher plus de réponses')}
        </button>
      </section>
    </section>
  );
}
