import { language } from '@scrollkit/i18n';
import { useLanguage } from '@scrollkit/ui/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRemote } from '../store';
import { PostActions } from './PostActions';

const compact = () => new Intl.NumberFormat(language(), { notation: 'compact', maximumFractionDigits: 1 });

function formatDate(value: string): string {
  const time = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) return '';
  return new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(time);
}

/**
 * What the desktop player shows right now: thumbnail, author, date, the description (expandable when long),
 * public counts and the post actions — one card, read at a glance.
 */
export function NowPlaying({ onReplies }: { onReplies(): void }) {
  const { t } = useLanguage();
  const { available, state } = useRemote();
  const post = state?.post ?? null;
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const caption = useRef<HTMLParagraphElement>(null);
  const name = post?.name || (post?.author ? `@${post.author}` : '');
  const platform = state?.platform?.name;
  const postId = post?.id;
  const text = post?.text ?? '';

  // A new post starts collapsed, with its images retried.
  useEffect(() => {
    if (postId !== undefined) {
      setExpanded(false);
      setPosterFailed(false);
      setAvatarFailed(false);
    }
  }, [postId]);

  useLayoutEffect(() => {
    const element = caption.current;
    if (!element || expanded) return;
    setOverflowing(text.length > 0 && element.scrollHeight > element.clientHeight + 1);
  }, [text, expanded]);

  const count = (value: number | undefined) => (value === undefined ? '' : compact().format(value));
  const date = post ? formatDate(post.date) : '';
  const initial = (post?.name || post?.author || '?').slice(0, 1).toUpperCase();

  return (
    <section className="card now-playing" aria-labelledby="now-title">
      <h2 id="now-title" className="visually-hidden">
        {t('En lecture')}
      </h2>
      {post ? (
        <>
          <div className="now-post">
            <div className="now-thumb" aria-hidden="true">
              {post.poster && !posterFailed ? (
                <img src={post.poster} alt="" loading="lazy" onError={() => setPosterFailed(true)} />
              ) : (
                <svg aria-hidden="true">
                  <use href="#play" />
                </svg>
              )}
            </div>
            <div className="now-text">
              <div className="now-author">
                <span className="now-avatar" aria-hidden="true">
                  {post.avatar && !avatarFailed ? (
                    <img src={post.avatar} alt="" onError={() => setAvatarFailed(true)} />
                  ) : (
                    initial
                  )}
                </span>
                <strong>{name}</strong>
                {platform ? <span className="platform-badge">{platform}</span> : null}
              </div>
              {post.name && post.author ? <p id="remote-author">@{post.author}</p> : null}
              {date ? (
                <time className="now-date" dateTime={post.date}>
                  {date}
                </time>
              ) : null}
            </div>
          </div>
          {text ? (
            <div className="now-caption-block">
              <p ref={caption} className="now-caption" data-expanded={expanded ? '' : undefined}>
                {text}
              </p>
              {overflowing || expanded ? (
                <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  {t(expanded ? 'Afficher moins' : 'Afficher plus')}
                </button>
              ) : null}
            </div>
          ) : null}
          <PostActions
            counts={{ like: count(post.likeCount), repost: count(post.repostCount), bookmark: count(post.bookmarkCount) }}
          >
            <button
              type="button"
              className="post-replies"
              aria-label={t('Voir les réponses')}
              disabled={!available}
              onClick={onReplies}
            >
              <svg aria-hidden="true">
                <use href="#comment-icon" />
              </svg>
              <span>{post.replyCount === undefined ? t('Réponses') : count(post.replyCount)}</span>
            </button>
          </PostActions>
        </>
      ) : (
        <p className="now-empty">{t(available ? 'Chargement de la vidéo…' : 'Ouvre le lecteur ScrollKit sur ton ordinateur.')}</p>
      )}
    </section>
  );
}
