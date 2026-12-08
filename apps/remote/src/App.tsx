import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { beacon, fetchStatus } from './api';
import { send, setRefresher } from './commands';
import { Header } from './components/Header';
import { PairingForm } from './components/PairingForm';
import { Player, type RemoteView } from './components/Player';
import { useFeedback } from './feedback';
import { pollDelay } from './playback';
import { phaseOf, useRemote } from './store';

/** A notice disappears after this long. */
const NOTICE_MS = 4000;

const SHORTCUTS: Record<string, string> = {
  ' ': 'toggle-play',
  ArrowUp: 'previous',
  ArrowDown: 'next',
  ArrowLeft: 'rewind',
  ArrowRight: 'forward',
  m: 'toggle-mute',
  '+': 'faster',
  '-': 'slower',
};

/** Re-renders every second while the connection is failing, so "reconnecting" turns into "offline" on time. */
function useConnectionPhase() {
  const store = useRemote();
  const [, tick] = useState(0);
  const failing = store.failingSince !== undefined;
  useEffect(() => {
    if (!failing) return;
    const timer = setInterval(() => tick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [failing]);
  return phaseOf(store);
}

export function App() {
  const paired = useRemote(store => store.paired);
  const everPaired = useRemote(store => store.everPaired);
  const answered = useRemote(store => store.answered);
  const phase = useConnectionPhase();
  const notice = useFeedback(store => store.notice);
  // A screen's QR code opens `/#screen=<code>`: go straight to the Screens view with the code filled in.
  const [view, setView] = useState<RemoteView>(() => (/^#screen=\d{6}$/.test(location.hash) ? 'screens' : 'remote'));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const viewRef = useRef<RemoteView>('remote');
  viewRef.current = view;
  const polling = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const update = useCallback(async () => {
    const { pairing, revision, held } = useRemote.getState();
    if (polling.current || pairing) return;
    polling.current = true;
    try {
      const result = await fetchStatus(held);
      if (revision === useRemote.getState().revision) {
        useRemote.getState().apply(result);
        useFeedback.getState().set({ playbackFeedback: '' });
      }
    } catch {
      if (revision === useRemote.getState().revision) useRemote.getState().disconnect();
    } finally {
      polling.current = false;
    }
  }, []);

  // Status polling: every 1.2 s while the relay answers, backing off up to 5 s while it does not, paused while the
  // page is hidden (the browser throttles it anyway) and refreshed at once when it shows again.
  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    const state = useRemote.getState();
    timer.current = setTimeout(
      async () => {
        if (!document.hidden) await update();
        schedule();
      },
      pollDelay(phaseOf(state), state.failures),
    );
  }, [update]);

  const retry = useCallback(() => {
    void update().then(schedule);
  }, [update, schedule]);

  useEffect(() => {
    setRefresher(() => void update());
    retry();
    const visible = () => {
      if (!document.hidden) retry();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', retry);
    const leave = () => {
      if (viewRef.current === 'replies') beacon('/api/command', { command: 'phone-replies', open: false });
    };
    window.addEventListener('pagehide', leave);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', retry);
      window.removeEventListener('pagehide', leave);
    };
  }, [update, retry]);

  useEffect(() => {
    if (!notice) return;
    const clear = setTimeout(() => useFeedback.getState().set({ notice: '' }), NOTICE_MS);
    return () => clearTimeout(clear);
  }, [notice]);

  // Keyboard (a paired Bluetooth keyboard, or the remote opened on a desktop browser).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        document.querySelector('dialog[open]') ||
        viewRef.current !== 'remote' ||
        (target instanceof Element && target.closest('input, button, select, [role="slider"], [role="application"]')) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const command = SHORTCUTS[event.key];
      if (command && useRemote.getState().playable) {
        event.preventDefault();
        void send(command);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="shell" data-phase={phase}>
      <Header phase={phase} onSession={() => setView('screens')} onSettings={() => setSettingsOpen(true)} />
      {paired ? (
        <Player
          view={view}
          setView={setView}
          phase={phase}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
          onRetry={retry}
        />
      ) : answered ? (
        <PairingForm expired={everPaired} />
      ) : (
        <Connecting offline={phase === 'offline'} onRetry={retry} />
      )}
    </main>
  );
}

/** Before the relay's first answer: a quiet wait, then what to check. */
function Connecting({ offline, onRetry }: { offline: boolean; onRetry(): void }) {
  const { t } = useLanguage();
  return (
    <section id="pairing" className="pairing">
      <div className="pair-card" role="status">
        <div className="pair-icon">
          <LucideIcon name={offline ? 'offline' : 'loading'} className={offline ? undefined : 'spin'} />
        </div>
        <h1>{t(offline ? 'Relais injoignable' : 'Connexion…')}</h1>
        {offline ? (
          <>
            <p>{t('Vérifie que le téléphone est sur le même Wi-Fi que l’ordinateur et que ScrollKit Remote tourne encore.')}</p>
            <button type="button" className="primary" onClick={onRetry}>
              {t('Réessayer')}
            </button>
          </>
        ) : null}
      </div>
    </section>
  );
}
