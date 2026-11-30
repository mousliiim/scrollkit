import { POST_ACTIONS, type PostAction } from '@scrollkit/protocol';
import { useLanguage } from '@scrollkit/ui/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { call, receivedId } from '../api';
import { refreshNow, refreshSoon } from '../commands';
import { useFeedback } from '../feedback';
import { useRemote } from '../store';

const LABELS: Record<PostAction, [string, string]> = {
  like: ['J’aime', 'Aimé'],
  bookmark: ['Enregistrer', 'Enregistré'],
  repost: ['Reposter', 'Reposté'],
};
const ICONS: Record<PostAction, string> = { like: '#heart', bookmark: '#bookmark', repost: '#repost' };
const ERRORS: Record<string, string> = {
  changed: 'La vidéo a changé. Réessaie sur le post affiché.',
  busy: 'Cette action est déjà en cours.',
  session: 'Connecte-toi à X sur l’ordinateur.',
  failed: 'X n’a pas confirmé cette action. Réessaie.',
};
/** A request without a result after this long is reported as unconfirmed. */
const RESULT_TIMEOUT_MS = 32000;

/** Like, repost and bookmark of the post shown on the desktop, with their public counts. */
export function PostActions({ counts, children }: { counts: Partial<Record<PostAction, string>>; children?: ReactNode }) {
  const { t } = useLanguage();
  const { playable, state } = useRemote();
  const { posts, postFeedback, set } = useFeedback();
  const post = state?.post ?? null;
  const results = state?.postResults ?? [];
  const capabilities = state?.platform?.capabilities;

  // Settle pending requests from the results reported by the player.
  useEffect(() => {
    let changed = false;
    const next = new Map(posts);
    let message: string | undefined;
    for (const [key, request] of posts) {
      const result = results.find(item => item.id === request.id);
      const expired = Date.now() - request.started > RESULT_TIMEOUT_MS;
      if (!result && !expired) continue;
      next.delete(key);
      changed = true;
      if (request.postId === post?.id && !result?.ok)
        message = ERRORS[result?.error ?? ''] ?? 'Le lecteur n’a pas confirmé cette action.';
    }
    if (changed) set({ posts: next, ...(message !== undefined && { postFeedback: message }) });
  }, [posts, results, post?.id, set]);

  // A different post clears the previous feedback.
  const feedbackFor = useRef(post?.id);
  const postId = post?.id;
  useEffect(() => {
    if (feedbackFor.current === postId) return;
    feedbackFor.current = postId;
    set({ postFeedback: '' });
  }, [postId, set]);

  async function toggle(kind: PostAction) {
    if (!playable || !post) return;
    const key = `${post.id}:${kind}`;
    if (useFeedback.getState().posts.has(key)) return;
    const request = { postId: post.id, kind, started: Date.now() };
    set({ posts: new Map(useFeedback.getState().posts).set(key, request), postFeedback: '' });
    try {
      const result = await call('command', { command: 'post-action', kind, postId: post.id, enabled: !post[kind] });
      const id = receivedId(result);
      const current = new Map(useFeedback.getState().posts);
      const entry = current.get(key);
      if (entry && id) current.set(key, { ...entry, id });
      set({ posts: current });
      refreshSoon();
    } catch (error) {
      const current = new Map(useFeedback.getState().posts);
      current.delete(key);
      set({
        posts: current,
        ...(useRemote.getState().state?.post?.id === request.postId && {
          postFeedback: error instanceof Error ? error.message : '',
        }),
      });
      refreshNow();
    }
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of actions inside the now-playing card, not a form group.
    <div className="post-actions" role="group" aria-labelledby="post-title">
      <h2 id="post-title" className="visually-hidden">
        {t('Publication')}
      </h2>
      <div className="post-buttons">
        {(['like', 'repost', 'bookmark'] as const)
          .filter(kind => POST_ACTIONS.includes(kind) && (!capabilities || capabilities.includes(kind)))
          .map(kind => {
            const busy = posts.has(`${post?.id}:${kind}`) || post?.pending.includes(kind) === true;
            const pressed = post?.[kind] === true;
            const label = t(LABELS[kind][Number(pressed)] ?? '');
            return (
              <button
                key={kind}
                type="button"
                data-post={kind}
                aria-pressed={pressed}
                aria-busy={busy}
                aria-label={counts[kind] ? `${label} (${counts[kind]})` : label}
                title={label}
                disabled={!playable || !post?.id || busy}
                onClick={() => void toggle(kind)}
              >
                <svg aria-hidden="true">
                  <use href={ICONS[kind]} />
                </svg>
                <span>{counts[kind] || label}</span>
              </button>
            );
          })}
        {children}
      </div>
      <p id="post-feedback" className="feedback" role="status">
        {t(postFeedback)}
      </p>
    </div>
  );
}
