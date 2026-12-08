import type { RemoteComment } from '@scrollkit/protocol';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useEffect, useRef, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { formatPostDate } from '../playback';
import { useRemote } from '../store';

const PHASE_MESSAGES: Record<string, string> = {
  loading: 'Chargement des réponses…',
  empty: 'Aucune réponse à afficher.',
  error: 'Impossible de charger les réponses depuis X.',
};

const compact = (language: string, value: number) =>
  new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

function Avatar({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="comment-avatar" aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        (name || '?').slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

function CommentList({ items }: { items: RemoteComment[] }) {
  const { language, t } = useLanguage();
  return (
    <ol id="phone-comments">
      {items.map(reply => (
        <li key={reply.id} data-nested={reply.nested ? '' : undefined}>
          <Avatar src={reply.avatar} name={reply.name || reply.author} />
          <div className="comment-body">
            <p className="comment-author">
              <strong>{reply.name || (reply.author ? `@${reply.author}` : '')}</strong>
              {reply.verified ? <LucideIcon name="verified" className="comment-verified" /> : null}
              {reply.name && reply.author ? <small>@{reply.author}</small> : null}
              {reply.date ? <small className="comment-date">· {formatPostDate(reply.date, language)}</small> : null}
            </p>
            <p className="comment-text">{reply.text}</p>
            {reply.likeCount ? (
              <p className="comment-likes">
                <LucideIcon name="like" />
                <span>{compact(language, reply.likeCount)}</span>
                <span className="visually-hidden">{t('J’aime')}</span>
              </p>
            ) : null}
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
  const { language, t } = useLanguage();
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
  const compactCount = (value: number) => compact(language, value);
  const message = !playable ? 'Ouvre le lecteur ScrollKit sur ton ordinateur.' : (PHASE_MESSAGES[phase] ?? '');
  return (
    <section id="comments-panel" className="comments" aria-labelledby="comments-title">
      <div className="list-head">
        <h2 id="comments-title">{t('Réponses')}</h2>
        {state?.post?.replyCount ? <span className="list-count">{compactCount(state.post.replyCount)}</span> : null}
      </div>
      <section ref={scroller} className="comments-scroll" aria-label={t('Réponses')}>
        <CommentList items={items} />
        {phase === 'loading' && !items.length && playable ? (
          <ul className="comment-skeletons" aria-hidden="true">
            {[0, 1, 2].map(index => (
              <li key={index}>
                <span className="comment-avatar skeleton" />
                <span className="row-body">
                  <span className="skeleton-line short" />
                  <span className="skeleton-line" />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p id="comments-feedback" className="list-empty" role="status">
          {t(feedback || message)}
        </p>
        <button
          type="button"
          className="more-button"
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
