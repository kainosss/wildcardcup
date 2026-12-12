import { useEffect, type ReactNode } from 'react';
import { hrefFor, type Route } from '../lib/router';
import { useStore } from '../lib/store';
import { IconFinals, IconLive, IconMore, IconPools, IconTeams } from './icons';

const NAV: { route: Route; label: string; Icon: typeof IconLive }[] = [
  { route: 'live', label: 'Live', Icon: IconLive },
  { route: 'teams', label: 'Teams', Icon: IconTeams },
  { route: 'pools', label: 'Pools', Icon: IconPools },
  { route: 'finals', label: 'Finals', Icon: IconFinals },
  { route: 'more', label: 'More', Icon: IconMore },
];

export function BottomNav({ route, go }: { route: Route; go: (r: Route) => void }) {
  return (
    <nav className="bottomnav" aria-label="Main">
      <ul>
        {NAV.map(({ route: r, label, Icon }) => (
          <li key={r}>
            <a
              href={hrefFor(r)}
              aria-current={route === r ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                go(r);
              }}
            >
              <Icon />
              {label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function TopBar({ title, chip, children }: { title: string; chip?: string; children?: ReactNode }) {
  const { mode } = useStore();
  const practice = mode === 'demo';
  return (
    <header className={practice ? 'topbar practice' : 'topbar'}>
      <div className="topbar-inner">
        {practice && (
          <span className="practice-flag" data-testid="practice-flag">
            Practice mode · not the real tournament
          </span>
        )}
        <div className="topbar-title">
          <h1>{title}</h1>
          {chip && <span className="stage-chip">{chip}</span>}
        </div>
        {children}
      </div>
    </header>
  );
}

/** Connectivity and unsaved-result warnings, shown on every screen. */
export function StatusBanners({ onRetryAll }: { onRetryAll?: () => void }) {
  const { online, drafts } = useStore();
  const unsaved = Object.values(drafts).filter((d) => d.status === 'failed').length;
  return (
    <>
      {!online && (
        <div className="banner error" role="status">
          You're offline. Results you enter are kept on this phone until they're saved.
        </div>
      )}
      {unsaved > 0 && (
        <div className="banner" role="status">
          <span>
            {unsaved} result{unsaved === 1 ? '' : 's'} not saved yet
          </span>
          {onRetryAll && (
            <button className="btn small" onClick={onRetryAll}>
              Retry
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function ToastHost() {
  const { toast, dismissToast } = useStore();
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(dismissToast, toast.action ? 7000 : 3500);
    return () => clearTimeout(t);
  }, [toast, dismissToast]);
  return (
    <div aria-live="polite" aria-atomic="true">
      {toast && (
        <div className={`toast ${toast.tone}`} role="status" key={toast.id}>
          <span className="msg">{toast.message}</span>
          {toast.action && (
            <button
              className="btn small"
              onClick={() => {
                const a = toast.action!;
                dismissToast();
                a.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
