import { language } from '@scrollkit/i18n';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { formatPostDate } from '../playback';
import { useRemote } from '../store';
import { Poster } from './NowPlaying';
import { PostActions } from './PostActions';
import { Sheet } from './Sheet';

const compact = (value: number | undefined) =>
  value === undefined ? '' : new Intl.NumberFormat(language(), { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** Like, repost, bookmark and the replies button, for the post on the computer. */
export function SocialRow({ onReplies, feedback = true }: { onReplies?(): void; feedback?: boolean }) {
  const { t } = useLanguage();
  const available = useRemote(store => store.available);
  const post = useRemote(store => store.state?.post ?? null);
  return (
    <PostActions
      feedback={feedback}
      counts={{ like: compact(post?.likeCount), repost: compact(post?.repostCount), bookmark: compact(post?.bookmarkCount) }}
    >
      {onReplies ? (
        <button
          type="button"
          className="post-replies"
          aria-label={t('Voir les réponses')}
          disabled={!available}
          onClick={onReplies}
        >
          <LucideIcon name="replies" />
          <span>{post?.replyCount === undefined ? t('Réponses') : compact(post.replyCount)}</span>
        </button>
      ) : null}
    </PostActions>
  );
}

/** Post header of the replies view and the post sheet: author picture, name, handle and date. */
export function PostAuthor() {
  const { language } = useLanguage();
  const post = useRemote(store => store.state?.post ?? null);
  if (!post) return null;
  return (
    <div className="post-author">
      <Poster src={post.avatar} className="post-avatar" />
      <span>
        <strong>{post.name || `@${post.author}`}</strong>
        <small>
          {post.name ? `@${post.author}` : ''}
          {post.date ? `${post.name ? ' · ' : ''}${formatPostDate(post.date, language)}` : ''}
        </small>
      </span>
    </div>
  );
}

/**
 * The post on the computer, read on the phone: full text, poster, actions and links to X. Opening it changes
 * nothing on the computer.
 */
export function PostSheet({ open, onClose, onReplies }: { open: boolean; onClose(): void; onReplies(): void }) {
  const { t } = useLanguage();
  const post = useRemote(store => store.state?.post ?? null);
  return (
    <Sheet id="post-sheet" title={t('Publication')} open={open} onClose={onClose}>
      {post ? (
        <article className="post-sheet">
          <PostAuthor />
          {post.text ? <p className="post-text">{post.text}</p> : null}
          {post.poster ? <Poster src={post.poster} className="post-poster" /> : null}
          <SocialRow
            feedback={false}
            onReplies={() => {
              onClose();
              onReplies();
            }}
          />
          <div className="post-links">
            {post.url ? (
              <a className="button-link" href={post.url} target="_blank" rel="noopener noreferrer">
                <LucideIcon name="external" />
                <span>{t('Ouvrir sur X')}</span>
              </a>
            ) : null}
            {post.profileURL ? (
              <a className="button-link" href={post.profileURL} target="_blank" rel="noopener noreferrer">
                <LucideIcon name="profile" />
                <span>{t('Voir le profil')}</span>
              </a>
            ) : null}
          </div>
        </article>
      ) : (
        <p className="list-empty">{t('Aucune vidéo en cours.')}</p>
      )}
    </Sheet>
  );
}
