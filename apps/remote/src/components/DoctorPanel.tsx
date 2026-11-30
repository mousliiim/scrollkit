import { useLanguage } from '@scrollkit/ui/react';
import { useState } from 'react';
import { call } from '../api';

type Diagnostics = Record<string, unknown>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/** Text of a measured value; `null` means the relay or the screen could not measure it. */
function shown(value: unknown, unit = '', unavailable = 'indisponible'): string {
  if (value === null || value === undefined || value === '') return unavailable;
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  if (typeof value === 'object') return JSON.stringify(value);
  return `${String(value)}${unit}`;
}

/**
 * Connection Doctor on the phone: what the relay and each screen really measured, and a local export without
 * secrets to attach to a bug report. Nothing is sent anywhere automatically.
 */
export function DoctorPanel() {
  const { t } = useLanguage();
  const [data, setData] = useState<Diagnostics>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      setData(record(await call('diagnostics')));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '');
    } finally {
      setLoading(false);
    }
  }

  function exportReport() {
    if (!data) return;
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `scrollkit-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const relay = record(data?.relay);
  const media = record(data?.media);
  const devices = Array.isArray(data?.devices) ? (data.devices as unknown[]).map(record) : [];
  const unavailable = t('indisponible');
  const value = (input: unknown, unit = '') => t(shown(input, unit, unavailable));

  return (
    <section id="doctor-panel" className="card doctor-card" aria-labelledby="doctor-title">
      <div className="module-heading">
        <h2 id="doctor-title">{t('Diagnostic de connexion')}</h2>
        <button type="button" id="doctor-refresh" onClick={() => void load()} disabled={loading}>
          {t(data ? 'Actualiser' : 'Analyser')}
        </button>
      </div>
      {error ? <p className="feedback">{t(error)}</p> : null}
      {data ? (
        <>
          <dl className="doctor-list">
            <dt>{t('Relais')}</dt>
            <dd>
              {shown(relay.version)} · {t('protocole')} {shown(relay.protocol)} · {shown(relay.platform)}
            </dd>
            <dt>{t('Réseau local')}</dt>
            <dd>
              {value(relay.lan)}
              {relay.wsl ? ` · WSL ${shown(relay.wslMode, '', unavailable)}` : ''}
              {relay.lanError ? ` · ${shown(relay.lanError)}` : ''}
            </dd>
            <dt>{t('Cache')}</dt>
            <dd>
              {shown(media.cacheMB, ' MB')} ·{' '}
              {t('{hits} lus en mémoire / {misses} téléchargés', {
                hits: shown(media.cacheHits),
                misses: shown(media.cacheMisses),
              })}
            </dd>
            <dt>{t('Préchargement')}</dt>
            <dd>
              {shown(media.prefetchedMB, ' MB')} · {t('utilisé')} {shown(media.prefetchUsedMB, ' MB')}
            </dd>
            <dt>{t('Source vidéo')}</dt>
            <dd>
              {value(media.upstreamMbps, ' Mbit/s')} · {shown(media.upstreamRequests)} {t('requêtes')} ·{' '}
              {shown(media.upstreamErrors)} {t('erreurs')}
            </dd>
          </dl>
          {devices
            .filter(device => device.role === 'screen')
            .map(device => {
              const screen = record(device.screen);
              const current = record(screen.current);
              const plan = record(screen.plan);
              return (
                <div key={String(device.id)} className="doctor-device">
                  <h3>
                    {shown(device.name) !== unavailable && device.name
                      ? String(device.name)
                      : t('Écran {number}', { number: shown(device.number) })}
                    {device.browser ? ` · ${String(device.browser)}` : ''}
                  </h3>
                  <dl className="doctor-list">
                    <dt>{t('Connexion')}</dt>
                    <dd>
                      {t(device.online ? 'En ligne' : 'Hors ligne')} · {shown(screen.connection)} · {shown(screen.runtime)} v
                      {shown(screen.protocol)}
                    </dd>
                    <dt>{t('Lecture')}</dt>
                    <dd>
                      {value(screen.state)} ·{' '}
                      {current.label
                        ? `${String(current.label)} ${shown(current.codec)}/${shown(current.container)}`
                        : unavailable}
                    </dd>
                    <dt>{t('Choix')}</dt>
                    <dd>
                      {shown(screen.quality)} · {plan.reason ? String(plan.reason) : unavailable}
                    </dd>
                    <dt>{t('Démarrage')}</dt>
                    <dd>{value(screen.startupMs, ' ms')}</dd>
                    <dt>{t('Mise en mémoire tampon')}</dt>
                    <dd>
                      {value(screen.bufferingMs, ' ms')} · {shown(screen.stalls)} {t('interruptions')}
                    </dd>
                    <dt>{t('Synchronisation')}</dt>
                    <dd>
                      {value(screen.driftMs, ' ms')} · RTT {value(screen.rttMs, ' ms')} · {shown(screen.hardSeeks)} {t('sauts')}
                    </dd>
                    <dt>{t('Débit')}</dt>
                    <dd>
                      {t('écran')} {value(screen.linkMbps, ' Mbit/s')} · {t('livré')} {value(screen.deliveredMbps, ' Mbit/s')}
                    </dd>
                    <dt>{t('Images perdues')}</dt>
                    <dd>
                      {screen.decodedFrames === null
                        ? unavailable
                        : `${shown(screen.droppedFrames)} / ${shown(screen.decodedFrames)}`}
                    </dd>
                    <dt>{t('Formats')}</dt>
                    <dd className="doctor-formats">{shown(screen.formats)}</dd>
                    <dt>{t('Dernière erreur')}</dt>
                    <dd>{screen.lastError ? String(screen.lastError) : '—'}</dd>
                  </dl>
                </div>
              );
            })}
          <button type="button" id="doctor-export" onClick={exportReport}>
            {t('Exporter le diagnostic')}
          </button>
          <p className="section-help">
            {t('Le fichier ne contient ni code, ni clé, ni adresse de vidéo. Rien n’est envoyé automatiquement.')}
          </p>
        </>
      ) : (
        <p className="section-help">{t('Analyse le relais et les écrans connectés pour comprendre une lecture qui échoue.')}</p>
      )}
    </section>
  );
}
