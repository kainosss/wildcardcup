// Stage 2 placeholder. The mobile organiser interface is built in Stage 3.
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  const [health, setHealth] = useState('checking…');
  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? 'API online' : `API error ${r.status}`))
      .catch(() => 'API unreachable')
      .then(setHealth);
  }, []);
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>The Wildcard Cup</h1>
      <p>Stage 2 foundation build. {health}.</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
