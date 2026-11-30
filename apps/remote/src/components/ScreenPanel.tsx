import { useLanguage } from '@scrollkit/ui/react';
import { type FormEvent, useState } from 'react';
import { call } from '../api';
import { useRemote } from '../store';

/** Links an external screen: shows its address and approves the code displayed on it. */
export function ScreenPanel() {
  const { t } = useLanguage();
  const { online, paired, state } = useRemote();
  // A QR code or link can carry the short-lived code shown on the screen: `/#screen=123456`.
  const [code, setCode] = useState(() => location.hash.match(/^#screen=(\d{6})$/)?.[1] ?? '');
  const [remember, setRemember] = useState(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [connectedOverride, setConnectedOverride] = useState<boolean>();
  const link = new URL('/screen', location.origin).href;
  const connected = connectedOverride ?? state?.screenConnected === true;

  async function manage(action: 'approve' | 'disconnect', data: unknown) {
    if (!online || !paired || sending) return;
    setSending(true);
    setFeedback('');
    try {
      const result = await call(`screen/${action}`, data);
      const isConnected = Boolean(result && typeof result === 'object' && 'connected' in result && result.connected === true);
      setConnectedOverride(isConnected);
      if (isConnected) setCode('');
      setFeedback(isConnected ? 'Écran associé.' : 'Diffusion arrêtée.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '');
    } finally {
      setSending(false);
      // The next status poll is the source of truth again.
      setTimeout(() => setConnectedOverride(undefined), 1500);
    }
  }

  async function copy() {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(link);
      else throw new Error('Clipboard unavailable');
      setFeedback('Adresse copiée.');
    } catch {
      const input = document.getElementById('screen-link');
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
        if (document.execCommand('copy')) {
          setFeedback('Adresse copiée.');
          return;
        }
      }
      setFeedback('Sélectionne l’adresse pour la copier.');
    }
  }

  function approve(event: FormEvent) {
    event.preventDefault();
    if (code.length === 6) void manage('approve', { code, remember });
  }

  return (
    <section id="screen-panel" className="card screen-card" aria-labelledby="screen-title">
      <div className="module-heading">
        <h2 id="screen-title">{t('Écran externe')}</h2>
        <span className="device-state" data-connected={connected ? '' : undefined}>
          {t(connected ? 'Connecté' : 'Aucun écran')}
        </span>
      </div>
      <div className="screen-body">
        <ol className="screen-steps">
          <li>{t('Ouvre ce lien dans le navigateur de l’autre écran.')}</li>
        </ol>
        <div className="screen-link-row">
          <input id="screen-link" type="url" readOnly aria-label={t('Adresse de l’écran externe')} value={link} />
          <button type="button" id="copy-screen" onClick={() => void copy()}>
            {t('Copier')}
          </button>
        </div>
        <ol className="screen-steps" start={2}>
          <li>{t('Saisis le code affiché sur cet écran.')}</li>
        </ol>
        <form id="screen-pair" onSubmit={approve}>
          <label htmlFor="external-code" className="visually-hidden">
            {t('Code affiché sur l’écran')}
          </label>
          <div className="screen-link-row">
            <input
              id="external-code"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              pattern="[0-9]{6}"
              maxLength={10}
              required
              value={code}
              onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            />
            <button type="submit" className="primary" disabled={!paired || !online || sending || code.length !== 6}>
              {t('Associer')}
            </button>
          </div>
          <label className="checkbox-row" htmlFor="remember-screen">
            <input
              id="remember-screen"
              type="checkbox"
              checked={remember}
              onChange={event => setRemember(event.target.checked)}
            />
            {t('Mémoriser cet écran (30 jours)')}
          </label>
        </form>
        <button
          type="button"
          id="disconnect-screen"
          hidden={!connected}
          disabled={!online || sending}
          onClick={() => void manage('disconnect', {})}
        >
          {t('Arrêter tous les écrans')}
        </button>
        <p id="screen-feedback" className="feedback" role="status">
          {t(feedback)}
        </p>
        <p className="section-help">
          {t(
            'Sur l’écran, « Activer le son » y déplace l’audio : l’ordinateur passe en muet dès que l’écran joue vraiment le son.',
          )}
        </p>
      </div>
    </section>
  );
}
