import { type DeviceSummary, deviceSummaries, QUALITY_MODES, type QualityMode } from '@scrollkit/protocol';
import { useLanguage } from '@scrollkit/ui/react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { call } from '../api';
import { useRemote } from '../store';

const REFRESH_MS = 2500;

/** Plain states for people; technical details live in the diagnostics. */
const STATE_LABELS: Record<string, string> = {
  idle: 'Connecté',
  resolving: 'Connexion…',
  loading: 'Connexion…',
  playing: 'Lecture',
  paused: 'En pause',
  buffering: 'Mise en mémoire tampon…',
  recovering: 'Optimisation…',
  switching: 'Optimisation…',
  unsupported: 'Vidéo non prise en charge',
  error: 'Erreur',
  blocked: 'Appuie sur l’écran pour lancer la vidéo',
  disconnected: 'Reconnexion…',
};

const QUALITY_LABELS: Record<QualityMode, string> = {
  auto: 'Automatique',
  original: 'Originale',
  'data-saver': 'Économie de données',
  quality: 'Qualité maximale',
  compatibility: 'Compatibilité maximale',
};

export const deviceLabel = (device: DeviceSummary, t: (source: string, values?: Record<string, string | number>) => string) =>
  device.name || t(device.role === 'screen' ? 'Écran {number}' : 'Téléphone {number}', { number: device.number });

/** Paired screens and phones: status, sound, quality, renaming, remembering and revocation. */
export function DevicesPanel() {
  const { t } = useLanguage();
  const { online, paired } = useRemote();
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [self, setSelf] = useState('');
  const [renaming, setRenaming] = useState<string>();
  const [name, setName] = useState('');
  const [feedback, setFeedback] = useState('');

  const refresh = useCallback(async () => {
    try {
      const result = await call('devices');
      const data = result && typeof result === 'object' ? (result as { devices?: unknown; self?: unknown }) : {};
      setDevices(deviceSummaries(data.devices));
      setSelf(typeof data.self === 'string' ? data.self : '');
    } catch {
      // The connection status already reports an offline relay.
    }
  }, []);

  useEffect(() => {
    if (!paired) return;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [paired, refresh]);

  async function act(action: string, body: Record<string, unknown>, done = '') {
    setFeedback('');
    try {
      await call(`devices/${action}`, body);
      if (done) setFeedback(done);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '');
    }
    await refresh();
  }

  function rename(event: FormEvent, id: string) {
    event.preventDefault();
    setRenaming(undefined);
    void act('rename', { id, name });
  }

  const screens = devices.filter(device => device.role === 'screen');
  const phones = devices.filter(device => device.role === 'phone');

  return (
    <section id="devices-panel" className="card devices-card" aria-labelledby="devices-title">
      <div className="module-heading">
        <h2 id="devices-title">{t('Appareils')}</h2>
        <span className="module-meta">{t('{count} écran(s)', { count: screens.length })}</span>
      </div>
      {screens.length === 0 ? <p className="section-help">{t('Aucun écran associé pour l’instant.')}</p> : null}
      <ul className="device-list">
        {[...screens, ...phones].map(device => (
          <li key={device.id} className="device" data-device={device.id} data-role={device.role}>
            <div className="device-head">
              <span className="device-dot" data-online={device.online ? '' : undefined} aria-hidden="true" />
              {renaming === device.id ? (
                <form className="device-rename" onSubmit={event => rename(event, device.id)}>
                  <label htmlFor={`name-${device.id}`} className="visually-hidden">
                    {t('Nom de l’appareil')}
                  </label>
                  <input
                    id={`name-${device.id}`}
                    value={name}
                    maxLength={40}
                    autoComplete="off"
                    onChange={event => setName(event.target.value)}
                  />
                  <button type="submit">{t('Enregistrer')}</button>
                </form>
              ) : (
                <strong className="device-name">{deviceLabel(device, t)}</strong>
              )}
              <span className="device-state" data-connected={device.online ? '' : undefined}>
                {device.id === self
                  ? t('Ce téléphone')
                  : !device.online
                    ? t('Hors ligne')
                    : device.role === 'screen'
                      ? t(STATE_LABELS[device.state ?? 'idle'] ?? 'Connecté')
                      : t('Connecté')}
                {device.role === 'screen' && device.online && device.label ? ` · ${device.label}` : ''}
              </span>
            </div>
            {device.browser ? <p className="device-meta">{device.browser}</p> : null}
            <div className="device-actions">
              {device.role === 'screen' ? (
                <>
                  <button
                    type="button"
                    className="device-audio"
                    aria-pressed={device.audio === 'here'}
                    disabled={!online || !device.online}
                    onClick={() => void act('audio', device.audio === 'off' ? { id: device.id } : {})}
                  >
                    {t(device.audio === 'here' ? 'Son ici' : device.audio === 'requested' ? 'Son demandé…' : 'Mettre le son ici')}
                  </button>
                  <label className="device-quality">
                    <span className="visually-hidden">{t('Qualité')}</span>
                    <select
                      value={device.quality ?? 'auto'}
                      disabled={!online}
                      onChange={event => void act('quality', { id: device.id, mode: event.target.value })}
                    >
                      {QUALITY_MODES.map(mode => (
                        <option key={mode} value={mode}>
                          {t(QUALITY_LABELS[mode])}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    aria-pressed={device.remembered}
                    disabled={!online}
                    onClick={() => void act('remember', { id: device.id, remember: !device.remembered })}
                  >
                    {t(device.remembered ? 'Mémorisé' : 'Mémoriser')}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="device-rename-button"
                disabled={!online}
                onClick={() => {
                  setRenaming(device.id);
                  setName(device.name);
                }}
              >
                {t('Renommer')}
              </button>
              {device.id !== self ? (
                <button
                  type="button"
                  className="device-revoke"
                  disabled={!online}
                  onClick={() => void act('revoke', { id: device.id }, 'Appareil retiré.')}
                >
                  {t('Retirer')}
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {screens.length > 1 ? (
        <button
          type="button"
          id="revoke-screens"
          disabled={!online}
          onClick={() => void act('revoke-all', { role: 'screen' }, 'Diffusion arrêtée.')}
        >
          {t('Retirer tous les écrans')}
        </button>
      ) : null}
      <p className="feedback" role="status">
        {t(feedback)}
      </p>
      <p className="section-help">
        {t(
          'Un écran mémorisé se reconnecte seul pendant 30 jours, même après un redémarrage du relais. Retire-le pour révoquer son accès.',
        )}
      </p>
    </section>
  );
}
