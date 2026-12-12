// Organiser app entry: loading / setup states, then the five-tab mobile shell. No sign-in.
import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { errorText, StoreProvider, useStore } from './lib/store';
import { useRoute, type Route } from './lib/router';
import { BottomNav, ToastHost } from './components/Shell';
import { LiveScreen } from './screens/Live';
import { TeamsScreen } from './screens/Teams';
import { PoolsScreen } from './screens/Pools';
import { FinalsScreen } from './screens/Finals';
import { MoreScreen } from './screens/More';
import { RestoreButton } from './components/Backup';

function StateScreen({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <main className="state-screen">
      <h1>{title}</h1>
      {children}
    </main>
  );
}

function SetupScreen() {
  const { createTournament, setMode } = useStore();
  const [name, setName] = useState('The Wildcard Cup');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await createTournament(name.trim() || undefined);
    } catch (x) {
      setErr(errorText(x));
      setBusy(false);
    }
  };
  return (
    <main className="state-screen">
      <h1>New tournament</h1>
      <form onSubmit={submit} className="panel" style={{ textAlign: 'left' }}>
        <div className="field">
          <label htmlFor="new-name">Tournament name</label>
          <input id="new-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <ul className="plain muted">
          <li>16 doubles teams in 2 pools of 8</li>
          <li>7 rounds on 8 courts (1–4 Pool A, 5–8 Pool B)</li>
          <li>First to 11 (you can switch to win by two later)</li>
        </ul>
        {err && <p className="field-error">{err}</p>}
        <button className="btn primary block big" disabled={busy}>
          {busy ? 'Creating…' : 'Create and add teams'}
        </button>
      </form>
      <section className="panel" style={{ textAlign: 'left' }}>
        <h2 style={{ marginTop: 0 }}>Other options</h2>
        <div className="stack">
          <button className="btn block" onClick={() => void setMode('demo')}>
            Practise first (practice mode)
          </button>
          <RestoreButton />
        </div>
      </section>
    </main>
  );
}

function App() {
  const { phase, data, boot } = useStore();
  const [route, go] = useRoute();
  const stage = data?.state.stage;
  const started = stage !== undefined && stage !== 'registration' && stage !== 'pool_draw';

  // Default screen: Live once play has started, otherwise Teams.
  useEffect(() => {
    if (phase === 'ready' && route === null) go(started ? 'live' : 'teams', true);
  }, [phase, route, started, go]);

  switch (phase) {
    case 'loading':
      return <StateScreen title="Loading…" />;
    case 'unreachable':
      return (
        <StateScreen title="Can't reach the server">
          <p>Check your connection. Unsaved scores stay on this phone.</p>
          <button className="btn primary big" onClick={() => void boot()}>
            Try again
          </button>
        </StateScreen>
      );
    case 'setup':
      return <SetupScreen />;
    case 'ready':
      break;
  }

  const current: Route = route ?? (started ? 'live' : 'teams');
  return (
    <div className="app">
      {current === 'live' && <LiveScreen go={go} />}
      {current === 'teams' && <TeamsScreen go={go} />}
      {current === 'pools' && <PoolsScreen go={go} />}
      {current === 'finals' && <FinalsScreen go={go} />}
      {current === 'more' && <MoreScreen />}
      <ToastHost />
      <BottomNav route={current} go={go} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>,
);
