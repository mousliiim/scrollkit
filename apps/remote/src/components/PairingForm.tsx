import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { type FormEvent, useRef, useState } from 'react';
import { pair, RelayError } from '../api';
import { useRemote } from '../store';

const SLOTS = 6;

/** Six-digit pairing code entry, rendered as slots over a single native input (OTP autofill works). */
export function PairingForm({ expired = false }: { expired?: boolean }) {
  const { t } = useLanguage();
  const { online, pairing, setPairing, apply } = useRemote();
  const [code, setCode] = useState('');
  const [caret, setCaret] = useState(0);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const digits = code.replace(/[^0-9]/g, '').slice(0, SLOTS);
  const updateCaret = () => setCaret(Math.min(input.current?.selectionStart ?? digits.length, SLOTS - 1));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!online || pairing || digits.length !== SLOTS) return;
    setPairing(true);
    setError('');
    try {
      const result = await pair(digits);
      setCode('');
      setInvalid(false);
      apply(result);
    } catch (failure) {
      if (failure instanceof RelayError && failure.status === 401) setInvalid(true);
      setError(failure instanceof Error ? failure.message : '');
    } finally {
      setPairing(false);
    }
  }

  return (
    <section id="pairing" className="pairing">
      <form id="pair" className="pair-card" aria-labelledby="pair-title" onSubmit={submit}>
        <div className="pair-icon">
          <LucideIcon name="tv" />
        </div>
        <h1 id="pair-title">{t('Connecte ton téléphone')}</h1>
        {expired ? (
          <p className="pair-expired" role="status">
            {t('La session a pris fin (relais redémarré ou code changé). Saisis le code actuel.')}
          </p>
        ) : null}
        <p id="pair-help">{t('Dans Chrome, ouvre le popup ScrollKit et recopie le code de jumelage à six chiffres.')}</p>
        <label htmlFor="code">{t('Code de jumelage')}</label>
        <div className="code-field">
          <div className="code-slots" aria-hidden="true">
            {Array.from({ length: SLOTS }, (_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: slots are positional and never reordered.
              <span key={index} data-caret={index === caret ? '' : undefined}>
                {digits[index] ?? ''}
              </span>
            ))}
          </div>
          <input
            ref={input}
            id="code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCapitalize="off"
            spellCheck={false}
            pattern="[0-9]{6}"
            maxLength={28}
            aria-describedby="pair-help pair-error"
            aria-invalid={invalid || undefined}
            required
            disabled={!online || pairing}
            value={digits}
            onChange={event => {
              setCode(event.target.value);
              setInvalid(false);
              setError('');
              requestAnimationFrame(updateCaret);
            }}
            onFocus={updateCaret}
            onClick={updateCaret}
            onKeyUp={updateCaret}
            onSelect={updateCaret}
          />
        </div>
        <p id="pair-error" className="feedback" role="alert">
          {error}
        </p>
        <button type="submit" className="primary pair-submit" disabled={!online || pairing || digits.length !== SLOTS}>
          <span>{t(pairing ? 'Connexion…' : 'Connecter')}</span>
          <LucideIcon name="arrow-right" />
        </button>
      </form>
    </section>
  );
}
