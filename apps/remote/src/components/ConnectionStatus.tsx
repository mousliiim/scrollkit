import { useLanguage } from '@scrollkit/ui/react';
import { useRemote } from '../store';

/** Relay / player connection pill of the top bar. */
export function ConnectionStatus() {
  const { t } = useLanguage();
  const { online, failed, paired, available } = useRemote();
  const [state, label] = failed
    ? ['offline', 'Relais indisponible']
    : !online
      ? ['waiting', 'Connexion…']
      : available
        ? ['ready', 'Lecteur connecté']
        : paired
          ? ['offline', 'Lecteur déconnecté']
          : ['waiting', 'Prêt à jumeler'];
  return (
    // The phone and its dot, like the remote indicator of the desktop player; the words stay for screen readers.
    <p id="status" className="connection" role="status" data-state={state} title={t(label)}>
      <svg className="connection-phone" aria-hidden="true">
        <use href="#phone-icon" />
      </svg>
      <span className="status-dot" aria-hidden="true" />
      <span className="connection-label visually-hidden">{t(label)}</span>
    </p>
  );
}
