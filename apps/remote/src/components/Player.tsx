import { type PlatformCapability, supports } from '@scrollkit/platform-sdk';
import type { IconName } from '@scrollkit/ui';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useEffect, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { usePosition } from '../hooks';
import type { ConnectionPhase } from '../playback';
import { setPreference, usePreferences } from '../preferences';
import { useRemote } from '../store';
import { CommentsPanel } from './CommentsPanel';
import { Controls } from './Controls';
import { DevicesPanel } from './DevicesPanel';
import { DoctorPanel } from './DoctorPanel';
import { Lists, type ListTab } from './Lists';
import { NowPlaying, Poster, Progress } from './NowPlaying';
import { PostAuthor, PostSheet, SocialRow } from './PostSheet';
import { ScreenPanel } from './ScreenPanel';
import { SettingsSheet } from './SettingsSheet';
import { Sheet } from './Sheet';
import { SpeedControl } from './SpeedControl';
import { TouchPad } from './TouchPad';

export type RemoteView = 'remote' | 'lists' | 'replies' | 'screens';

interface Tab {
  view: RemoteView;
  label: string;
  icon: IconName;
  badge?: boolean;
}

/** Bottom navigation between the views, under the thumb. */
function TabBar({ tabs, view, setView }: { tabs: Tab[]; view: RemoteView; setView(view: RemoteView): void }) {
  const { t } = useLanguage();
  return (
    <nav className="tabbar" aria-label={t('Vues de la télécommande')}>
      {tabs.map(tab => (
        <button
          key={tab.view}
          type="button"
          id={`tab-${tab.view}`}
          className="tab"
          aria-current={tab.view === view ? 'page' : undefined}
          onClick={() => setView(tab.view)}
        >
          <LucideIcon name={tab.icon} />
          <span>{t(tab.label)}</span>
          {tab.badge ? <span className="tab-badge" aria-hidden="true" /> : null}
        </button>
      ))}
    </nav>
  );
}

/** Outside the main view: what plays, a thin progress line, play/pause and next. A tap goes back to the controls. */
function MiniPlayer({ onOpen }: { onOpen(): void }) {
  const { t } = useLanguage();
  const playable = useRemote(store => store.playable);
  const post = useRemote(store => store.state?.post ?? null);
  const paused = useRemote(store => store.state?.paused !== false);
  const { time, duration } = usePosition(true);
  if (!post) return null;
  return (
    <div className="mini" id="mini-player">
      <button type="button" className="mini-open" aria-label={t('Revenir aux commandes')} onClick={onOpen}>
        <Poster src={post.poster} className="mini-poster" />
        <span className="mini-text">
          <strong>{post.name || `@${post.author}`}</strong>
          <span>{post.text || t('Vidéo')}</span>
        </span>
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t(paused ? 'Lire' : 'Pause')}
        disabled={!playable}
        onClick={() => void send('toggle-play')}
      >
        <LucideIcon name={paused ? 'play' : 'pause'} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={t('Vidéo suivante')}
        disabled={!playable}
        onClick={() => void send('next')}
      >
        <LucideIcon name="next" />
      </button>
      <span
        className="mini-progress"
        aria-hidden="true"
        style={{ transform: `scaleX(${duration ? Math.min(1, time / duration) : 0})` }}
      />
    </div>
  );
}

const BANNERS: Partial<Record<ConnectionPhase, [icon: IconName, title: string, hint: string]>> = {
  reconnecting: ['loading', 'Reconnexion…', 'Le relais ne répond plus. Les commandes reprennent dès son retour.'],
  offline: [
    'offline',
    'Relais injoignable',
    'Vérifie que le téléphone est sur le même Wi-Fi que l’ordinateur et que ScrollKit Remote tourne encore.',
  ],
  idle: ['system', 'Lecteur fermé', 'Ouvre le lecteur ScrollKit sur ton ordinateur.'],
};

/** One line saying what is wrong and what to do, instead of disabled controls without explanation. */
function ConnectionBanner({ phase, onRetry }: { phase: ConnectionPhase; onRetry(): void }) {
  const { t } = useLanguage();
  const banner = BANNERS[phase];
  if (!banner) return null;
  const [icon, title, hint] = banner;
  return (
    <div id="player-hint" className="banner" data-phase={phase} role="status">
      <LucideIcon name={icon} className={phase === 'reconnecting' ? 'spin' : undefined} />
      <span>
        <strong>{t(title)}</strong>
        <small>{t(hint)}</small>
      </span>
      {phase === 'offline' ? (
        <button type="button" className="text-button" onClick={onRetry}>
          {t('Réessayer')}
        </button>
      ) : null}
    </div>
  );
}

interface PlayerProps {
  view: RemoteView;
  setView(view: RemoteView): void;
  phase: ConnectionPhase;
  settingsOpen: boolean;
  setSettingsOpen(open: boolean): void;
  onRetry(): void;
}

/** The paired remote: four views under a bottom tab bar, and sheets for the post, speed and settings. */
export function Player({ view, setView, phase, settingsOpen, setSettingsOpen, onRetry }: PlayerProps) {
  const { t } = useLanguage();
  const { paired, state } = useRemote();
  const { mode } = usePreferences();
  const notice = useFeedback(store => store.notice);
  const [listTab, setListTab] = useState<ListTab>('up-next');
  const [postOpen, setPostOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [readingReplies, setReadingReplies] = useState(false);
  const screenConnected = state?.screenConnected === true;
  // Until the desktop reports its platform, every control stays available (and disabled while unplayable).
  const capabilities = state?.platform?.capabilities;
  const can = (...wanted: PlatformCapability[]) => !capabilities || wanted.some(item => supports(capabilities, item));

  const tabs: Tab[] = [
    { view: 'remote', label: 'Lecture', icon: 'controls' },
    { view: 'lists', label: 'À suivre', icon: 'up-next' },
    ...(can('comments') ? [{ view: 'replies' as const, label: 'Réponses', icon: 'replies' as const }] : []),
    ...(can('external-playback')
      ? [{ view: 'screens' as const, label: 'Écrans', icon: 'tv' as const, badge: screenConnected }]
      : []),
  ];
  const current = tabs.some(tab => tab.view === view) ? view : 'remote';

  useEffect(() => {
    if (!paired) {
      setSettingsOpen(false);
      setPostOpen(false);
      setSpeedOpen(false);
      setView('remote');
    }
  }, [paired, setSettingsOpen, setView]);

  // The player loads replies for phones only while one of them shows them; the computer's own panels stay as they are.
  useEffect(() => {
    if (current === 'replies' && !readingReplies) {
      setReadingReplies(true);
      useFeedback.getState().set({ commentsFeedback: '' });
      void send('phone-replies', { open: true }, { dialog: 'comments' });
    } else if (current !== 'replies' && readingReplies) {
      setReadingReplies(false);
      if (useRemote.getState().available) void send('phone-replies', { open: false });
    }
  }, [current, readingReplies]);

  return (
    <section id="player" className="views" data-view={current} aria-labelledby="player-title">
      <h1 id="player-title" className="visually-hidden">
        {t('Télécommande')}
      </h1>
      <ConnectionBanner phase={phase} onRetry={onRetry} />
      <div className="view" id="view-remote" hidden={current !== 'remote'}>
        <div className="now-block">
          <NowPlaying onOpen={() => setPostOpen(true)} />
          <Progress active={current === 'remote'} />
          <SocialRow onReplies={can('comments') ? () => setView('replies') : undefined} />
        </div>
        <div className="mode-switch segmented" role="tablist" aria-label={t('Mode de contrôle')}>
          <button
            type="button"
            role="tab"
            id="mode-buttons"
            aria-selected={mode === 'buttons'}
            aria-controls="mode-panel"
            onClick={() => setPreference('mode', 'buttons')}
          >
            <LucideIcon name="controls" />
            {t('Commandes')}
          </button>
          <button
            type="button"
            role="tab"
            id="mode-pad"
            aria-selected={mode === 'pad'}
            aria-controls="mode-panel"
            onClick={() => setPreference('mode', 'pad')}
          >
            <LucideIcon name="pad" />
            {t('Pavé tactile')}
          </button>
        </div>
        <div
          id="mode-panel"
          className="mode-panel"
          role="tabpanel"
          aria-labelledby={mode === 'pad' ? 'mode-pad' : 'mode-buttons'}
        >
          {mode === 'pad' ? <TouchPad active={current === 'remote'} /> : <Controls onSpeed={() => setSpeedOpen(true)} />}
        </div>
      </div>
      <div className="view" id="view-lists" hidden={current !== 'lists'}>
        {current === 'lists' ? (
          <Lists tab={listTab} setTab={setListTab} discover={can('discovery', 'search', 'shuffle')} />
        ) : null}
      </div>
      <div className="view" id="view-replies" hidden={current !== 'replies'}>
        <PostAuthor />
        <CommentsPanel open={current === 'replies'} />
      </div>
      <div className="view" id="view-screens" hidden={current !== 'screens'}>
        <ScreenPanel />
        {current === 'screens' ? <DevicesPanel /> : null}
        {current === 'screens' ? <DoctorPanel /> : null}
      </div>
      {current !== 'remote' ? <MiniPlayer onOpen={() => setView('remote')} /> : null}
      <p id="notice" className="toast" role="status" hidden={!notice}>
        {t(notice)}
      </p>
      <TabBar tabs={tabs} view={current} setView={setView} />
      <PostSheet open={postOpen} onClose={() => setPostOpen(false)} onReplies={() => setView('replies')} />
      <Sheet id="speed-sheet" title={t('Vitesse de lecture')} open={speedOpen} onClose={() => setSpeedOpen(false)}>
        <SpeedControl />
      </Sheet>
      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </section>
  );
}
