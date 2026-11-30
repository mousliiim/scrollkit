import { useLanguage } from '@scrollkit/ui/react';
import type { RemoteView } from './Player';

export interface Tab {
  view: RemoteView;
  label: string;
  icon: string;
  badge?: boolean;
}

/** Bottom navigation between the remote's views, reachable with one thumb. */
export function TabBar({ tabs, view, setView }: { tabs: Tab[]; view: RemoteView; setView(view: RemoteView): void }) {
  const { t } = useLanguage();
  return (
    <nav className="tabbar" aria-label={t('Vues de la télécommande')}>
      {tabs.map(tab => (
        <button
          key={tab.view}
          type="button"
          id={`tab-${tab.view}`}
          className="tab"
          aria-current={tab.view === view ? 'page' : undefined}
          onClick={() => setView(tab.view)}
        >
          <svg aria-hidden="true">
            <use href={tab.icon} />
          </svg>
          <span>{t(tab.label)}</span>
          {tab.badge ? <span className="tab-badge" aria-hidden="true" /> : null}
        </button>
      ))}
    </nav>
  );
}
