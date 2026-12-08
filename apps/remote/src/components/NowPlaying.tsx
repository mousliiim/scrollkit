import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useState } from 'react';
import { seekTo, usePosition } from '../hooks';
import { formatTime } from '../playback';
import { useRemote } from '../store';
import { Slider } from './Slider';

/** Picture of a post: the video poster, or a quiet placeholder. */
export function Poster({ src, className }: { src: string; className: string }) {
  // A new picture gets a new try: the failure is remembered per source.
  const [failed, setFailed] = useState('');
  return (
    <span className={className} aria-hidden="true">
      {src && failed !== src ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} />
      ) : (
        <LucideIcon name="play" />
      )}
    </span>
  );
}

/** The video playing on the computer: poster, author, the post text as a title. A tap opens the post. */
export function NowPlaying({ onOpen }: { onOpen(): void }) {
  const { t } = useLanguage();
  const { available, state } = useRemote();
  const post = state?.post ?? null;
  const name = post?.name || (post?.author ? `@${post.author}` : '');
  const platform = state?.platform?.name;
  if (!post) {
    return (
      <div className="now now-empty" aria-busy={available || undefined}>
        <span className="now-poster skeleton" aria-hidden="true" />
        <span className="now-text">
          <span className="skeleton-line short" />
          <span className="skeleton-line" />
        </span>
      </div>
    );
  }
  return (
    <button type="button" id="now-playing" className="now" aria-label={`${t('Publication')} : ${name}`} onClick={onOpen}>
      <Poster src={post.poster} className="now-poster" />
      <span className="now-text">
        <span className="now-author">
          <strong>{name}</strong>
          {platform ? <span aria-hidden="true"> · {platform}</span> : null}
        </span>
        <span className="now-title">{post.text || t('Vidéo')}</span>
      </span>
      <LucideIcon name="chevron-right" className="now-chevron" />
    </button>
  );
}

/** Position in the video: drag or tap to seek, with the elapsed time and the length. */
export function Progress({ active }: { active: boolean }) {
  const { t } = useLanguage();
  const playable = useRemote(store => store.playable);
  const { time, duration, key } = usePosition(active);
  const [dragging, setDragging] = useState<number | undefined>();
  const shown = dragging ?? time;
  const known = duration > 0;
  return (
    <div className="progress" data-dragging={dragging !== undefined || undefined}>
      <span className="time" id="remote-time">
        {formatTime(shown)}
      </span>
      <Slider
        id="remote-seek"
        className="seek"
        label={t('Position dans la vidéo')}
        value={known ? Math.min(shown, duration) : 0}
        min={0}
        max={known ? duration : 1}
        step={5}
        valueText={known ? `${formatTime(shown)} / ${formatTime(duration)}` : formatTime(shown)}
        disabled={!playable || !known}
        onInput={value => setDragging(value)}
        onCommit={value => {
          setDragging(undefined);
          seekTo(key, value);
        }}
      />
      <span className="time" id="remote-duration">
        {known ? formatTime(duration) : '–:––'}
      </span>
    </div>
  );
}
