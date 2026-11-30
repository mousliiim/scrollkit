import { useCallback, useEffect, useRef, useState } from 'react';
import { beacon, fetchStatus } from './api';
import { send, setRefresher } from './commands';
import { PairingForm } from './components/PairingForm';
import { Player, type RemoteView } from './components/Player';
import { Topbar } from './components/Topbar';
import { useFeedback } from './feedback';
import { useRemote } from './store';

/** The relay answers immediately; polling every 1.2 s keeps the controls in step with the player. */
const POLL_INTERVAL_MS = 1200;

const SHORTCUTS: Record<string, string> = {
  ' ': 'toggle-play',
  ArrowUp: 'previous',
  ArrowDown: 'next',
  ArrowLeft: 'rewind',
  ArrowRight: 'forward',
  m: 'toggle-mute',
  r: 'replies',
  '+': 'faster',
  '-': 'slower',
};

export function App() {
  const paired = useRemote(store => store.paired);
  // A screen's QR code opens `/#screen=<code>`: go straight to the Screens view with the code filled in.
  const [view, setView] = useState<RemoteView>(() => (/^#screen=\d{6}$/.test(location.hash) ? 'screens' : 'remote'));
  const [displayOpen, setDisplayOpen] = useState(false);
  const viewRef = useRef<RemoteView>('remote');
  viewRef.current = view;
  const displayRef = useRef(false);
  displayRef.current = displayOpen;
  const polling = useRef(false);

  const update = useCallback(async () => {
    const { pairing, revision } = useRemote.getState();
    if (polling.current || pairing) return;
    polling.current = true;
    try {
      const result = await fetchStatus();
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

  useEffect(() => {
    setRefresher(() => void update());
    void update();
    const timer = setInterval(() => {
      if (!document.hidden) void update();
    }, POLL_INTERVAL_MS);
    const visible = () => {
      if (!document.hidden) void update();
    };
    document.addEventListener('visibilitychange', visible);
    const leave = () => {
      if (viewRef.current === 'replies') beacon('/api/command', { command: 'phone-replies', open: false });
    };
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', leave);
    };
  }, [update]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        displayRef.current ||
        viewRef.current === 'replies' ||
        viewRef.current === 'screens' ||
        (target instanceof Element && target.closest('input, button, select')) ||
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
    <main className="shell">
      <Topbar />
      {paired ? (
        <Player view={view} setView={setView} displayOpen={displayOpen} setDisplayOpen={setDisplayOpen} />
      ) : (
        <PairingForm />
      )}
    </main>
  );
}
