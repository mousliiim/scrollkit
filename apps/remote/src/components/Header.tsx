import { deviceSummaries } from '@scrollkit/protocol';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { useEffect, useState } from 'react';
import { call } from '../api';
import type { ConnectionPhase } from '../playback';
import { useRemote } from '../store';

const REFRESH_MS = 15000;

/** Names of the external screens playing the video ("Salon"), refreshed while one is connected. */
function useScreenNames(): string[] {
  const { t } = useLanguage();
  const connected = useRemote(store => store.state?.screenConnected === true);
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!connected) {
      setNames([]);
      return;
    }
    let live = true;
    const load = async () => {
      try {
        const result = await call('devices');
        const devices = deviceSummaries(result && typeof result === 'object' ? (result as { devices?: unknown }).devices : []);
        if (!live) return;
        setNames(
          devices
            .filter(device => device.role === 'screen' && device.online)
            .map(device => device.name || t('Écran {number}', { number: device.number })),
        );
      } catch {
        // The connection state already says when the relay is unreachable.
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [connected, t]);
  return names;
}

const STATUS: Record<ConnectionPhase, [state: string, label: string]> = {
  connecting: ['waiting', 'Connexion…'],
  unpaired: ['waiting', 'Prêt à jumeler'],
  idle: ['offline', 'Lecteur déconnecté'],
  ready: ['ready', 'Lecteur connecté'],
  reconnecting: ['waiting', 'Reconnexion…'],
  offline: ['offline', 'Relais indisponible'],
};

/**
 * Top bar: what this phone controls (the computer, and the external screens that mirror it) with the connection
 * state, the mark, and the settings. The session chip opens the Screens view.
 */
export function Header({ phase, onSession, onSettings }: { phase: ConnectionPhase; onSession(): void; onSettings(): void }) {
  const { t } = useLanguage();
  const names = useScreenNames();
  const paired = useRemote(store => store.paired);
  const [state, label] = STATUS[phase];
  const target = names.length ? names.join(', ') : t('Ordinateur');
  return (
    <header className="header">
      <button
        type="button"
        id="session"
        className="session"
        disabled={!paired}
        aria-label={`${t('Contrôle')} : ${target}. ${t(label)}`}
        onClick={onSession}
      >
        <LucideIcon name={names.length ? 'tv' : 'system'} className="session-icon" />
        <span className="session-name">{target}</span>
        <span id="status" className="status-dot" data-state={state} role="status" title={t(label)}>
          <span className="visually-hidden">{t(label)}</span>
        </span>
      </button>
      <img className="header-mark" src="/scrollkit-mark.svg" width={30} height={30} alt="ScrollKit" />
      <button
        type="button"
        id="open-playback"
        className="icon-button"
        aria-haspopup="dialog"
        aria-label={t('Réglages')}
        title={t('Réglages')}
        onClick={onSettings}
      >
        <LucideIcon name="settings" />
      </button>
    </header>
  );
}
