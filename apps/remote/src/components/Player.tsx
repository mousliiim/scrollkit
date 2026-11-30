import { type PlatformCapability, supports } from '@scrollkit/platform-sdk';
import { useLanguage } from '@scrollkit/ui/react';
import { useEffect, useState } from 'react';
import { send } from '../commands';
import { useFeedback } from '../feedback';
import { useRemote } from '../store';
import { CommentsPanel } from './CommentsPanel';
import { DevicesPanel } from './DevicesPanel';
import { DiscoverBar } from './DiscoverBar';
import { DisplayDialog } from './DisplayDialog';
import { DoctorPanel } from './DoctorPanel';
import { HistoryCard } from './HistoryCard';
import { NowPlaying } from './NowPlaying';
import { PlaybackControls } from './PlaybackControls';
import { RepliesCard } from './RepliesCard';
import { ScreenPanel } from './ScreenPanel';
import { type Tab, TabBar } from './TabBar';

export type RemoteView = 'remote' | 'history' | 'replies' | 'screens';

interface PlayerProps {
  view: RemoteView;
  setView(view: RemoteView): void;
  displayOpen: boolean;
  setDisplayOpen(open: boolean): void;
}

/** Controls shown once the phone is paired, split into views reachable from the bottom tab bar. */
export function Player({ view, setView, displayOpen, setDisplayOpen }: PlayerProps) {
  const { t } = useLanguage();
  const { paired, available, state } = useRemote();
  const notice = useFeedback(store => store.notice);
  const screenConnected = state?.screenConnected === true;
  const [commentsOpen, setCommentsOpen] = useState(false);
  // Until the desktop reports its platform, every control stays available (and disabled while unplayable).
  const capabilities = state?.platform?.capabilities;
  const can = (...wanted: PlatformCapability[]) => !capabilities || wanted.some(item => supports(capabilities, item));

  const tabs: Tab[] = [
    { view: 'remote', label: 'Télécommande', icon: '#remote-icon' },
    { view: 'history', label: 'Historique', icon: '#history-icon' },
    ...(can('comments') ? [{ view: 'replies' as const, label: 'Réponses', icon: '#comment-icon' }] : []),
    ...(can('external-playback') ? [{ view: 'screens' as const, label: 'Écrans', icon: '#screen', badge: screenConnected }] : []),
  ];
  const current = tabs.some(tab => tab.view === view) ? view : 'remote';

  useEffect(() => {
    if (!paired) {
      setDisplayOpen(false);
      setView('remote');
    }
  }, [paired, setDisplayOpen, setView]);

  // The player loads replies for phones only while one of them shows the replies view.
  useEffect(() => {
    if (current === 'replies' && !commentsOpen) {
      setCommentsOpen(true);
      useFeedback.getState().set({ commentsFeedback: '' });
      void send('phone-replies', { open: true }, { dialog: 'comments' });
    } else if (current !== 'replies' && commentsOpen) {
      setCommentsOpen(false);
      if (useRemote.getState().available) void send('phone-replies', { open: false });
    }
  }, [current, commentsOpen]);

  return (
    <section id="player" className="views" aria-labelledby="player-title">
      <h1 id="player-title" className="visually-hidden">
        {t('Télécommande')}
      </h1>
      <p id="player-hint" className="player-hint" hidden={!paired || available}>
        {t('Ouvre le lecteur ScrollKit sur ton ordinateur.')}
      </p>
      <div className="view" id="view-remote" hidden={current !== 'remote'}>
        {can('discovery', 'search', 'shuffle') ? <DiscoverBar /> : null}
        <NowPlaying onReplies={() => setView('replies')} />
        <PlaybackControls onSettings={() => setDisplayOpen(true)} />
      </div>
      <div className="view" id="view-history" hidden={current !== 'history'}>
        <HistoryCard />
      </div>
      <div className="view" id="view-replies" hidden={current !== 'replies'}>
        <RepliesCard />
        <CommentsPanel open={current === 'replies'} />
      </div>
      <div className="view" id="view-screens" hidden={current !== 'screens'}>
        <ScreenPanel />
        {current === 'screens' ? <DevicesPanel /> : null}
        {current === 'screens' ? <DoctorPanel /> : null}
      </div>
      <DisplayDialog open={displayOpen} onClose={() => setDisplayOpen(false)} />
      <p id="notice" className="feedback toast" role="status">
        {t(notice)}
      </p>
      <TabBar tabs={tabs} view={current} setView={setView} />
    </section>
  );
}
