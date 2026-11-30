import { useLanguage } from '@scrollkit/ui/react';
import { chooseLanguage } from '../language';
import { ConnectionStatus } from './ConnectionStatus';

export function Topbar() {
  const { language, t } = useLanguage();
  return (
    <header className="topbar">
      <ConnectionStatus />
      <div className="brand">
        <img src="/scrollkit-mark.svg" width={36} height={36} alt="ScrollKit" />
      </div>
      <div className="language-picker">
        <span aria-hidden="true">{language.toUpperCase()}</span>
        <svg aria-hidden="true">
          <use href="#chevron-down" />
        </svg>
        <select
          id="remote-language"
          className="language-select"
          aria-label={t('Langue')}
          value={language}
          onChange={event => chooseLanguage(event.target.value)}
        >
          <option value="en" lang="en">
            English
          </option>
          <option value="fr" lang="fr">
            Français
          </option>
        </select>
      </div>
    </header>
  );
}
